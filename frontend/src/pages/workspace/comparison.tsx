import { ArrowRight, ChevronDown, FileSearch, LoaderCircle, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useOutletContext, useSearchParams } from "react-router-dom";

import { ComparisonReview } from "@/components/comparison-review";
import { ComparisonSourceStep } from "@/components/comparison-source-step";
import { ResearchTaskNavigation } from "@/components/research/research-task-navigation";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import {
  comparisonExtraDocumentIds,
  comparisonResearchHref,
  comparisonRevision,
  type Comparison,
  type ComparisonChart,
  type ComparisonCreatePayload,
  type ComparisonField,
  type ComparisonFieldKey,
  type ComparisonListItem,
  type ComparisonPatchPayload,
  type ComparisonTarget,
  type ReviewStatus,
} from "@/lib/comparison";
import type { Provider, SourceDocument } from "@/lib/types";
import { useUnsavedChanges } from "@/lib/use-unsaved-changes";

type SetupMode = "auto" | "manual";
type SavedSetup = {
  paper_document_id?: number;
  paper_document_ids?: number[];
  provider_id?: number;
  setup_mode?: SetupMode;
  goal?: string;
  metric?: string;
  target?: ComparisonTarget;
};

const DEFAULT_AUTO_METRIC = "核对实验条件与主要结果";

function positiveInteger(value: string | null | undefined) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function uniqueIds(ids: number[], primary?: number) {
  return [...new Set(ids.filter((id) => Number.isSafeInteger(id) && id > 0 && id !== primary))];
}

function readSavedSetup(key: string): SavedSetup {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as SavedSetup;
    return {
      paper_document_id: positiveInteger(String(parsed.paper_document_id ?? "")),
      paper_document_ids: Array.isArray(parsed.paper_document_ids) ? uniqueIds(parsed.paper_document_ids.map(Number)) : [],
      provider_id: positiveInteger(String(parsed.provider_id ?? "")),
      setup_mode: parsed.setup_mode === "manual" ? "manual" : "auto",
      goal: typeof parsed.goal === "string" ? parsed.goal : "",
      metric: typeof parsed.metric === "string" ? parsed.metric : "",
      target: {
        model: typeof parsed.target?.model === "string" ? parsed.target.model : "",
        table: typeof parsed.target?.table === "string" ? parsed.target.table : "",
        qualifier: typeof parsed.target?.qualifier === "string" ? parsed.target.qualifier : "",
      },
    };
  } catch {
    return {};
  }
}

function sameFieldDraft(left: ComparisonField, right: ComparisonField) {
  return left.paper.value === right.paper.value
    && left.run.value === right.run.value
    && left.paper.excerpt === right.paper.excerpt
    && left.run.excerpt === right.run.excerpt
    && left.paper.chunk_id === right.paper.chunk_id
    && left.run.chunk_id === right.run.chunk_id
    && (left.paper.document_id ?? null) === (right.paper.document_id ?? null)
    && (left.run.document_id ?? null) === (right.run.document_id ?? null)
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
  const returnConversationId = positiveInteger(params.get("return_conversation"));
  const providerStorageKey = `research-provider-${user?.id ?? "current"}`;
  const setupStorageKey = `comparison-setup-${user?.id ?? "current"}`;

  const [documents, setDocuments] = useState<SourceDocument[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [history, setHistory] = useState<ComparisonListItem[]>([]);
  const [paperId, setPaperId] = useState("");
  const [runId, setRunId] = useState("");
  const [paperSupplementalIds, setPaperSupplementalIds] = useState<number[]>([]);
  const [runSupplementalIds, setRunSupplementalIds] = useState<number[]>([]);
  const [providerId, setProviderId] = useState("");
  const [setupMode, setSetupMode] = useState<SetupMode>("auto");
  const [goal, setGoal] = useState("");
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
  const [savingField, setSavingField] = useState<ComparisonFieldKey>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [reviewFeedback, setReviewFeedback] = useState<{ id: number; error?: string; notice?: string }>();
  const createController = useRef<AbortController | null>(null);
  const savingRef = useRef(false);
  const currentIdRef = useRef<number | undefined>(undefined);
  const entryApplied = useRef(false);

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
      return String(presets.find((preset) => preset.compatible && String(preset.id) === preferred)?.id
        ?? presets.find((preset) => preset.compatible)?.id ?? "");
    });
  }, [providerStorageKey]);

  useEffect(() => {
    void refresh().catch((reason) => setError(reason instanceof Error ? reason.message : "加载失败"))
      .finally(() => setLoading(false));
    return () => createController.current?.abort();
  }, [refresh]);

  useEffect(() => {
    if (loading || entryApplied.current) return;
    entryApplied.current = true;
    const ready = documents.filter((document) => document.status === "ready");
    const saved = readSavedSetup(setupStorageKey);
    const queryPaper = positiveInteger(params.get("paper"));
    const queryRun = positiveInteger(params.get("run"));
    const queryProvider = positiveInteger(params.get("provider"));
    const savedPaper = ready.some((document) => document.id === saved.paper_document_id)
      ? saved.paper_document_id
      : undefined;
    const nextPaper = queryPaper && ready.some((document) => document.id === queryPaper) ? queryPaper : savedPaper;
    if (nextPaper) {
      setPaperId(String(nextPaper));
      setPaperSupplementalIds((saved.paper_document_ids ?? []).filter((id) => (
        id !== nextPaper && ready.some((document) => document.id === id)
      )));
    }
    if (queryRun && ready.some((document) => document.id === queryRun)) {
      setRunId(String(queryRun));
    }
    const provider = queryProvider ?? saved.provider_id;
    if (provider && providers.some((item) => item.compatible && item.id === provider)) {
      setProviderId(String(provider));
      localStorage.setItem(providerStorageKey, String(provider));
    }
    setSetupMode(saved.setup_mode ?? "auto");
    setGoal(saved.goal ?? "");
    setMetric(saved.metric ?? "");
    setTargetModel(saved.target?.model ?? "");
    setTargetTable(saved.target?.table ?? "");
    setTargetQualifier(saved.target?.qualifier ?? "");
  }, [documents, loading, params, providerStorageKey, providers, setupStorageKey]);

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
  const requestedMetric = setupMode === "manual" ? metric.trim() : goal.trim() || DEFAULT_AUTO_METRIC;
  const canStart = ready.some((doc) => String(doc.id) === paperId)
    && ready.some((doc) => String(doc.id) === runId)
    && paperId !== runId && !!providerId
    && (setupMode === "auto" || !!metric.trim())
    && requestedMetric.length <= 120
    && !busy && !uploading;

  function setSetupLocation() {
    const next: Record<string, string> = {};
    if (returnConversationId) next.return_conversation = String(returnConversationId);
    setParams(next, { replace: true });
  }

  function persistSetup() {
    const saved: SavedSetup = {
      paper_document_id: positiveInteger(paperId),
      paper_document_ids: paperSupplementalIds,
      provider_id: positiveInteger(providerId),
      setup_mode: setupMode,
      goal: goal.trim(),
      metric: metric.trim(),
      target: {
        model: targetModel.trim() || null,
        table: targetTable.trim() || null,
        qualifier: targetQualifier.trim() || null,
      },
    };
    localStorage.setItem(setupStorageKey, JSON.stringify(saved));
  }

  function selectPrimary(kind: "paper" | "run", id: string) {
    if (kind === "paper") {
      setPaperId(id);
      setPaperSupplementalIds((ids) => ids.filter((item) => String(item) !== id));
    } else {
      setRunId(id);
      setRunSupplementalIds((ids) => ids.filter((item) => String(item) !== id));
    }
  }

  function backToSetup() {
    if (hasUnsavedChanges && !window.confirm("返回会放弃尚未保存的修改，确定继续吗？")) return;
    discardUnsavedChanges();
    setDrafts({});
    setChartDraft(undefined);
    setCurrent(undefined);
    setError("");
    setNotice("");
    setReviewFeedback(undefined);
    setSetupLocation();
  }

  function newComparison() {
    if (hasUnsavedChanges && !window.confirm("还有尚未保存的修改，确定新建核验吗？")) return;
    discardUnsavedChanges();
    setCurrent(undefined);
    setDrafts({});
    setChartDraft(undefined);
    setPaperId("");
    setRunId("");
    setPaperSupplementalIds([]);
    setRunSupplementalIds([]);
    setSetupMode("auto");
    setGoal("");
    setMetric("");
    setTargetModel("");
    setTargetTable("");
    setTargetQualifier("");
    setError("");
    setNotice("");
    setReviewFeedback(undefined);
    setSetupLocation();
  }

  function replaceRun() {
    if (!current) return;
    if (hasUnsavedChanges && !window.confirm("更换运行记录会放弃尚未保存的修改，确定继续吗？")) return;
    discardUnsavedChanges();
    setPaperId(String(current.paper_document_id));
    setPaperSupplementalIds(comparisonExtraDocumentIds(current, "paper"));
    setRunId("");
    setRunSupplementalIds([]);
    if (current.provider_id && providers.some((item) => item.id === current.provider_id && item.compatible)) {
      setProviderId(String(current.provider_id));
    }
    setSetupMode("manual");
    setMetric(current.metric);
    setGoal("");
    setTargetModel(current.target?.model ?? "");
    setTargetTable(current.target?.table ?? "");
    setTargetQualifier(current.target?.qualifier ?? "");
    setDrafts({});
    setChartDraft(undefined);
    setCurrent(undefined);
    setError("");
    setReviewFeedback(undefined);
    setSetupLocation();
    setNotice("已复用论文、相关附录、目标和模型，请选择新的运行记录。");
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

  async function createDocuments(files: File[]) {
    const readyDocuments: SourceDocument[] = [];
    const failures: string[] = [];
    for (const file of files) {
      const form = new FormData();
      form.append("upload", file);
      try {
        const saved = await api<SourceDocument>("/documents", { method: "POST", body: form });
        setDocuments((previous) => [saved, ...previous.filter((doc) => doc.id !== saved.id)]);
        if (saved.status === "ready") readyDocuments.push(saved);
        else failures.push(`${saved.filename}：${saved.error_message || "文件尚未解析完成"}`);
      } catch (reason) {
        failures.push(`${file.name}：${reason instanceof Error ? reason.message : "上传失败"}`);
      }
    }
    return { readyDocuments, failures };
  }

  async function uploadSource(
    kind: "paper" | "run",
    files: File[],
    placement: "primary" | "supplemental" = "primary",
  ) {
    if (busy || uploading || !files.length) return;
    setUploading(kind);
    setUploadErrors((previous) => ({ ...previous, [kind]: "" }));
    setNotice("");
    try {
      const { readyDocuments, failures } = await createDocuments(files);
      const ids = readyDocuments.map((doc) => doc.id);
      if (placement === "primary" && readyDocuments[0]) {
        selectPrimary(kind, String(readyDocuments[0].id));
        setNotice(`${kind === "paper" ? "论文" : "实验结果"}“${readyDocuments[0].filename}”已保存并选中。`);
      } else if (ids.length) {
        if (kind === "paper") setPaperSupplementalIds((currentIds) => uniqueIds([...currentIds, ...ids], positiveInteger(paperId)));
        else setRunSupplementalIds((currentIds) => uniqueIds([...currentIds, ...ids], positiveInteger(runId)));
        setNotice(`已添加 ${ids.length} 份${kind === "paper" ? "论文补充材料" : "运行补充文件"}。`);
      }
      if (failures.length) setUploadErrors((previous) => ({ ...previous, [kind]: failures.join("；") }));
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
      const extraPaper = uniqueIds(paperSupplementalIds, Number(paperId))
        .filter((id) => ready.some((doc) => doc.id === id));
      const extraRun = uniqueIds(runSupplementalIds, Number(runId))
        .filter((id) => ready.some((doc) => doc.id === id));
      const payload: ComparisonCreatePayload = {
        paper_document_id: Number(paperId),
        run_document_id: Number(runId),
        paper_document_ids: extraPaper,
        run_document_ids: extraRun,
        provider_id: Number(providerId),
        metric: requestedMetric,
      };
      if (setupMode === "auto" && goal.trim()) payload.goal = goal.trim();
      if (setupMode === "manual" && (target.model || target.table || target.qualifier)) payload.target = target;
      const result = await api<Comparison>("/research/comparisons", {
        method: "POST",
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      setCurrent(result);
      setDrafts({});
      setChartDraft(result.chart ?? undefined);
      const nextParams: Record<string, string> = { comparison: String(result.id) };
      if (returnConversationId) nextParams.return_conversation = String(returnConversationId);
      setParams(nextParams, { replace: true });
      persistSetup();
      window.dispatchEvent(new Event("research-history-changed"));
      setNotice("核验结果已生成。请先看摘要，再按需展开依据。");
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
    const next: Record<string, string> = { comparison: String(id) };
    if (returnConversationId) next.return_conversation = String(returnConversationId);
    setParams(next);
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

  function discardFieldDraft(key: ComparisonFieldKey) {
    setDrafts((previous) => {
      const updated = { ...previous };
      delete updated[key];
      return updated;
    });
    setReviewFeedback(undefined);
  }

  function applyComparisonUpdate(saved: Comparison, savedKey?: ComparisonFieldKey) {
    setCurrent(saved);
    setDrafts((previous) => {
      const updated = { ...previous };
      if (savedKey) delete updated[savedKey];
      const byKey = new Map(saved.fields.map((field) => [field.key, field]));
      for (const key of Object.keys(updated) as ComparisonFieldKey[]) {
        const serverField = byKey.get(key);
        const draft = updated[key];
        if (serverField && draft) updated[key] = { ...draft, status: serverField.status };
      }
      return updated;
    });
    if (!chartDirty) setChartDraft(saved.chart ?? undefined);
  }

  function buildFieldUpdate(row: ComparisonField) {
    return {
      key: row.key,
      paper_value: row.paper.value,
      run_value: row.run.value,
      paper_source: {
        excerpt: row.paper.excerpt,
        chunk_id: row.paper.chunk_id,
        document_id: row.paper.document_id ?? null,
      },
      run_source: {
        excerpt: row.run.excerpt,
        chunk_id: row.run.chunk_id,
        document_id: row.run.document_id ?? null,
      },
      review_status: row.review_status,
      note: row.note,
    };
  }

  async function saveField(row: ComparisonField): Promise<Comparison> {
    if (!current || current.status === "confirmed" || savingRef.current) {
      throw new Error(current?.status === "confirmed" ? "已确认的核验记录不可再修改。" : "当前有另一项操作正在进行。");
    }
    if (
      (row.paper.excerpt === null) !== (row.paper.chunk_id === null)
      || (row.run.excerpt === null) !== (row.run.chunk_id === null)
    ) {
      throw new Error("原文摘录和文本片段必须同时选择或同时清除。");
    }
    const comparisonId = current.id;
    savingRef.current = true;
    setSavingField(row.key);
    setError("");
    setReviewFeedback(undefined);
    try {
      const payload: ComparisonPatchPayload = {
        expected_revision: comparisonRevision(current),
        updates: [buildFieldUpdate(row)],
      };
      const result = await api<Comparison>(`/research/comparisons/${comparisonId}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      if (currentIdRef.current !== comparisonId) throw new Error("核验记录已切换，本次修改未应用到当前页面。");
      applyComparisonUpdate(result, row.key);
      window.dispatchEvent(new Event("research-history-changed"));
      setReviewFeedback({ id: comparisonId, notice: `“${row.label}”的修改已保存。` });
      return result;
    } finally {
      savingRef.current = false;
      setSavingField(undefined);
    }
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
      const payload: ComparisonPatchPayload = {
        expected_revision: comparisonRevision(current),
        updates: [{ ...buildFieldUpdate(row), review_status: state }],
      };
      const result = await api<Comparison>(`/research/comparisons/${comparisonId}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      if (currentIdRef.current !== comparisonId) return null;
      applyComparisonUpdate(result, row.key);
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
      const payload: ComparisonPatchPayload = {
        expected_revision: comparisonRevision(current),
        confirm: true,
      };
      const saved = await api<Comparison>(`/research/comparisons/${comparisonId}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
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
      if (currentIdRef.current === comparisonId) setError(reason instanceof Error ? reason.message : "确认失败");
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
      if (payload.series && payload.series.paper.rows.length === 0 && payload.series.run.rows.length === 0) delete payload.series;
      if (payload.images && !payload.images.paper?.page_number && !payload.images.paper?.figure_label && !payload.images.paper?.crop
        && !payload.images.run?.stored_name && !payload.images.paper?.note && !payload.images.run?.note) delete payload.images;
      const saved = await api<Comparison>(`/research/comparisons/${comparisonId}/chart`, {
        method: "PUT",
        body: JSON.stringify({ ...payload, expected_revision: comparisonRevision(current) }),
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

  async function attachMaterials(side: "paper" | "run", documentIds: number[]): Promise<Comparison> {
    if (!current || current.status === "confirmed") throw new Error("已确认的核验记录不可补挂资料。");
    const comparisonId = current.id;
    const primary = side === "paper" ? current.paper_document_id : current.run_document_id;
    const existing = comparisonExtraDocumentIds(current, side);
    const next = uniqueIds([...existing, ...documentIds], primary);
    if (next.length === existing.length) return current;
    setBusy(true);
    try {
      const payload: ComparisonPatchPayload = {
        expected_revision: comparisonRevision(current),
        ...(side === "paper" ? { paper_document_ids: next } : { run_document_ids: next }),
      };
      const saved = await api<Comparison>(`/research/comparisons/${comparisonId}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      if (currentIdRef.current !== comparisonId) throw new Error("核验记录已切换，请重新打开后补挂资料。");
      applyComparisonUpdate(saved);
      window.dispatchEvent(new Event("research-history-changed"));
      return saved;
    } finally {
      setBusy(false);
    }
  }

  async function uploadAndAttachMaterials(side: "paper" | "run", files: File[]): Promise<Comparison> {
    if (!current || current.status === "confirmed" || !files.length) throw new Error("请选择要补挂的文件。");
    setUploading(side);
    try {
      const { readyDocuments, failures } = await createDocuments(files);
      if (!readyDocuments.length) throw new Error(failures.join("；") || "文件未能解析为可用资料。");
      const saved = await attachMaterials(side, readyDocuments.map((document) => document.id));
      if (failures.length) setNotice(`部分文件未挂载：${failures.join("；")}`);
      else setNotice(`已补挂 ${readyDocuments.length} 份${side === "paper" ? "论文补充材料" : "运行补充文件"}。`);
      return saved;
    } finally {
      setUploading(undefined);
    }
  }

  const askHref = current ? comparisonResearchHref(current.id, returnConversationId) : "/research";

  return <div className="mx-auto max-w-6xl space-y-5 pb-12">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900 sm:text-3xl">实验核验</h1>
        <p className="mt-1.5 text-sm text-slate-500">先看结论，再按需核对论文、附录、运行补充文件和原文依据。</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {current && <button type="button" onClick={newComparison} disabled={busy || savingField !== undefined} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-blue-700 disabled:opacity-40"><FileSearch className="size-4" />新建实验核验</button>}
        <button type="button" onClick={() => { void refreshWorkspace(); }} disabled={busy || loading || !!uploading || savingField !== undefined} className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-40"><RefreshCw className="size-4" />刷新</button>
      </div>
    </div>

    {!current && <ResearchTaskNavigation task="comparison" disabled={busy || !!uploading} />}

    {!current && <div className="grid items-stretch gap-4 lg:grid-cols-2">
      <ComparisonSourceStep kind="paper" documents={documents} selectedId={paperId}
        supplementalIds={paperSupplementalIds} onSelect={(id) => selectPrimary("paper", id)}
        onSupplementalChange={setPaperSupplementalIds} onUpload={uploadSource}
        uploading={uploading === "paper"} disabled={busy || !!uploading || loading} error={uploadErrors.paper} />
      <ComparisonSourceStep kind="run" documents={documents} selectedId={runId}
        supplementalIds={runSupplementalIds} onSelect={(id) => selectPrimary("run", id)}
        onSupplementalChange={setRunSupplementalIds} onUpload={uploadSource}
        uploading={uploading === "run"} disabled={busy || !!uploading || loading} error={uploadErrors.run} />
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
        <label className="block text-xs font-medium text-slate-700">使用的模型
          <select value={providerId} onChange={(event) => { setProviderId(event.target.value); localStorage.setItem(providerStorageKey, event.target.value); }} disabled={busy || !!uploading || loading} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal text-slate-900 outline-none transition-colors focus:border-blue-400 focus:ring-3 focus:ring-blue-500/10 disabled:bg-slate-50">
            <option value="">请选择模型</option>
            {compatible.map((provider) => <option value={provider.id} key={provider.id}>{provider.name} · {provider.model}</option>)}
          </select>
        </label>
        <label className="block text-xs font-medium text-slate-700">目标识别方式
          <select aria-label="目标识别方式" value={setupMode} onChange={(event) => setSetupMode(event.target.value as SetupMode)} disabled={busy || !!uploading} className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal text-slate-900 outline-none focus:border-blue-400">
            <option value="auto">按材料自动识别目标</option>
            <option value="manual">手动指定目标</option>
          </select>
        </label>
      </div>

      {setupMode === "auto"
        ? <label className="mt-4 block text-xs font-medium text-slate-700">希望核对什么
          <input value={goal} maxLength={120} onChange={(event) => setGoal(event.target.value)} disabled={busy || !!uploading} placeholder="帮我看看这次运行是否复现了论文结果" className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-normal text-slate-900 outline-none focus:border-blue-400 focus:ring-3 focus:ring-blue-500/10 disabled:bg-slate-50" />
          <span className="mt-1.5 block text-[11px] font-normal leading-5 text-slate-500">可留空按材料识别；也可以在“手动指定目标”中填写要核对的指标和实验、表号和目标模型。</span>
        </label>
        : <details open className="mt-4 rounded-xl border border-slate-200/80 bg-slate-50/50 px-3.5 py-2.5">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-xs font-medium text-slate-700 [&::-webkit-details-marker]:hidden">
            <span>手动指定目标</span><ChevronDown className="size-4 text-slate-400" />
          </summary>
          <div className="mt-3 border-t border-slate-200/70 pt-3">
            <label className="block text-xs font-medium text-slate-700">要核对的指标和实验
              <input value={metric} onChange={(event) => setMetric(event.target.value)} disabled={busy || !!uploading} maxLength={120} placeholder="例如 top-1 error" className="mt-1.5 h-11 w-full rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-normal text-slate-900 outline-none focus:border-blue-400 focus:ring-3 focus:ring-blue-500/10 disabled:bg-slate-50" />
              {metric.trim().length > 120 && <span role="alert" className="mt-1 block text-xs font-normal text-amber-700">当前 {metric.trim().length} 字，最多 120 字。</span>}
            </label>
            <fieldset className="mt-3 grid gap-3 border-t border-slate-200/70 pt-3 sm:grid-cols-3">
              <legend className="sr-only">目标实验信息（可选）</legend>
              <label className="block text-xs font-medium text-slate-600">目标模型
                <input aria-label="目标模型" value={targetModel} maxLength={100} onChange={(event) => setTargetModel(event.target.value)} disabled={busy || !!uploading} placeholder="例如 ResNet-50" className="mt-1.5 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal text-slate-900 outline-none focus:border-blue-400 disabled:bg-slate-50" />
              </label>
              <label className="block text-xs font-medium text-slate-600">表号
                <input aria-label="目标表号" value={targetTable} maxLength={40} onChange={(event) => setTargetTable(event.target.value)} disabled={busy || !!uploading} placeholder="例如 Table A.1" className="mt-1.5 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal text-slate-900 outline-none focus:border-blue-400 disabled:bg-slate-50" />
              </label>
              <label className="block text-xs font-medium text-slate-600">限定条件
                <input aria-label="目标限定条件" value={targetQualifier} maxLength={160} onChange={(event) => setTargetQualifier(event.target.value)} disabled={busy || !!uploading} placeholder="例如 10-crop 验证集" className="mt-1.5 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal text-slate-900 outline-none focus:border-blue-400 disabled:bg-slate-50" />
              </label>
            </fieldset>
          </div>
        </details>}

      {setupMode === "manual" && targetTable.trim() && !targetModel.trim() && <p role="alert" className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800">已填写表号但缺少目标模型。请补充目标模型，或在生成后的复核页手动选择目标行。</p>}
      {!compatible.length && !loading && <p className="mt-3 text-sm text-amber-700">当前没有可用的模型预设，请先去<Link to="/settings" className="font-medium underline">模型设置</Link>配置模型。</p>}
      {paperId && runId && paperId === runId && <p role="alert" className="mt-3 text-sm text-amber-700">论文和实验结果必须是两份不同的资料，请重新选择。</p>}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button disabled={!canStart} onClick={() => void createComparison()} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-blue-700 disabled:opacity-40">
          {busy ? <LoaderCircle className="size-4 animate-spin" /> : <FileSearch className="size-4" />}{busy ? "正在整理实验结果…" : "生成核验结果"}
        </button>
        {creating && <button type="button" onClick={() => createController.current?.abort()} className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-50">取消生成</button>}
        <span className="text-xs text-slate-500">主文件与补充文件会一起参与检索，选中资料将发送至所选模型整理。</span>
      </div>
    </section>}

    {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs leading-5 text-red-700">{error}</p>}
    {notice && <p role="status" className="rounded-xl border border-blue-200 bg-blue-50 p-3.5 text-xs leading-5 text-blue-800">{notice}</p>}

    {displayed && current && <ComparisonReview comparison={displayed} savedComparison={current}
      documents={documents}
      hasUnsavedChanges={hasUnsavedChanges}
      onBack={backToSetup}
      onEdit={editField}
      onDiscardField={discardFieldDraft}
      onSaveField={saveField}
      onReview={reviewField}
      reviewError={reviewFeedback?.id === current.id ? reviewFeedback.error : undefined}
      reviewNotice={reviewFeedback?.id === current.id ? reviewFeedback.notice : undefined}
      onConfirm={confirmComparison}
      onReplaceRun={replaceRun}
      onAttachMaterials={attachMaterials}
      onUploadMaterials={uploadAndAttachMaterials}
      askHref={askHref}
      chart={displayedChart}
      onChartChange={editChart}
      onChartSave={saveChart}
      chartSaving={chartSaving}
      chartDirty={chartDirty}
      chartError={chartError}
      chartNotice={chartNotice}
      busy={busy || !!uploading}
      savingField={savingField} />}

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
              {Number.isInteger(row.revision) && <span className="text-[11px] tabular-nums text-slate-400">v{row.revision}</span>}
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

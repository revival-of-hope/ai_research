import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileText,
  HelpCircle,
  LoaderCircle,
  Search,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { api } from "@/lib/api";
import { ComparisonCharts } from "@/components/comparison-charts";
import type {
  ComparisonChart,
  Comparison,
  ComparisonEvidence,
  ComparisonEvidenceContext,
  ComparisonField,
  ComparisonFieldKey,
  ComparisonSourceChunk,
  ReviewStatus,
} from "@/lib/comparison";
import { cn } from "@/lib/utils";

type EvidenceSide = "paper" | "run";
type FieldFilter = "all" | "attention" | "unresolved";
type SidePanel = {
  context?: ComparisonEvidenceContext & { pending?: boolean };
  contextLoading: boolean;
  contextError: string;
  editorOpen: boolean;
  chunks: ComparisonSourceChunk[];
  query: string;
  chunksLoading: boolean;
  chunksError: string;
  selectionError: string;
};

type Props = {
  comparison: Comparison;
  savedComparison?: Comparison;
  hasUnsavedChanges?: boolean;
  onBack: () => void;
  onEdit: (key: ComparisonFieldKey, change: Partial<ComparisonField>) => void;
  onReview: (row: ComparisonField, status: Exclude<ReviewStatus, "pending">) => Promise<Comparison | null> | void;
  onConfirm: () => Promise<Comparison | null> | void;
  busy: boolean;
  savingField?: ComparisonFieldKey;
  reviewError?: string;
  reviewNotice?: string;
  chart?: ComparisonChart | null;
  onChartChange: (chart: ComparisonChart) => void;
  onChartSave: () => Promise<Comparison | null> | void;
  chartSaving?: boolean;
  chartDirty?: boolean;
  chartError?: string;
  chartNotice?: string;
};

const comparisonLabels: Record<ComparisonField["status"], string> = {
  aligned: "一致",
  mismatch: "存在差异",
  questionable: "一致存疑",
  unknown: "证据不足",
};

const statusPillStyles: Record<ComparisonField["status"], string> = {
  aligned: "bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200/80",
  mismatch: "bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-200/80",
  questionable: "bg-blue-50 text-blue-700 ring-1 ring-inset ring-blue-200/80",
  unknown: "bg-slate-100 text-slate-600 ring-1 ring-inset ring-slate-200/80",
};

const reviewLabels: Record<ComparisonField["review_status"], string> = {
  pending: "待复核",
  confirmed: "已核实",
  unresolved: "未解决",
};

const reviewTextStyles: Record<ComparisonField["review_status"], string> = {
  pending: "text-blue-700",
  confirmed: "text-emerald-700",
  unresolved: "text-amber-700",
};

const coreKeys: ComparisonFieldKey[] = [
  "dataset", "version", "split", "model", "training", "preprocessing", "metric", "unit",
];

const comparabilityCopy = {
  conflict: {
    title: "存在明确条件冲突，暂不能直接比较",
    box: "border-red-200 bg-red-50/70 text-red-950",
    iconColor: "text-red-600",
    Icon: ShieldAlert,
  },
  insufficient: {
    title: "证据不足，暂不能判断能否直接比较",
    box: "border-amber-200 bg-amber-50/70 text-amber-950",
    iconColor: "text-amber-600",
    Icon: AlertTriangle,
  },
  questionable: {
    title: "核心条件已确认，次要信息仍存疑",
    box: "border-sky-200 bg-sky-50/70 text-sky-950",
    iconColor: "text-sky-600",
    Icon: HelpCircle,
  },
  comparable: {
    title: "实验条件完全一致",
    box: "border-emerald-200 bg-emerald-50/70 text-emerald-950",
    iconColor: "text-emerald-600",
    Icon: ShieldCheck,
  },
} as const;

function sideLabel(side: EvidenceSide) {
  return side === "paper" ? "论文" : "运行摘要";
}

function emptyPanels(): Record<EvidenceSide, SidePanel> {
  const empty = (): SidePanel => ({
    contextLoading: false,
    contextError: "",
    editorOpen: false,
    chunks: [],
    query: "",
    chunksLoading: false,
    chunksError: "",
    selectionError: "",
  });
  return { paper: empty(), run: empty() };
}

function normalizeText(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/(?<=\w)-\s+(?=\w)/g, "").replace(/\s+/g, " ").trim();
}

function highlightExcerpt(content: string, excerpt: string | null): ReactNode {
  const clean = excerpt?.trim();
  if (!clean) return content;
  const escaped = clean.split(/\s+/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const match of content.matchAll(new RegExp(escaped.join("\\s+"), "gi"))) {
    const start = match.index ?? 0;
    if (start > cursor) parts.push(content.slice(cursor, start));
    parts.push(<mark key={`${start}-${parts.length}`} className="rounded bg-amber-200/80 px-0.5 text-slate-900">{match[0]}</mark>);
    cursor = start + match[0].length;
  }
  if (!parts.length) return content;
  if (cursor < content.length) parts.push(content.slice(cursor));
  return parts;
}

function evidenceIncomplete(evidence: ComparisonEvidence) {
  return (evidence.excerpt === null) !== (evidence.chunk_id === null);
}

function matchesField(field: ComparisonField, reference: string) {
  return field.key === reference || field.label === reference;
}

function fieldKeyFor(comparison: Comparison, reference: string) {
  return comparison.fields.find((field) => matchesField(field, reference))?.key;
}

function preferredFieldKey(comparison: Comparison): ComparisonFieldKey | undefined {
  const pending = comparison.fields.filter((field) => field.review_status === "pending");
  const pendingKeys = new Set(pending.map((field) => field.key));
  const reasons = (comparison.comparability?.reasons ?? []).map((reason) => fieldKeyFor(comparison, reason.field)).filter((key): key is ComparisonFieldKey => key !== undefined);
  return reasons.find((key) => pendingKeys.has(key))
    ?? pending.find((field) => field.status !== "aligned")?.key ?? pending[0]?.key ?? reasons[0]
    ?? comparison.fields.find((field) => field.status !== "aligned")?.key ?? comparison.fields[0]?.key;
}

export function ComparisonReview({
  comparison, savedComparison, hasUnsavedChanges = false,
  onBack, onEdit, onReview, onConfirm, busy, savingField, reviewError, reviewNotice,
  chart, onChartChange, onChartSave, chartSaving, chartDirty, chartError, chartNotice,
}: Props) {
  const [activeKey, setActiveKey] = useState<ComparisonFieldKey | undefined>(() => preferredFieldKey(comparison));
  const [fieldFilter, setFieldFilter] = useState<FieldFilter>("all");
  const [panels, setPanels] = useState<Record<EvidenceSide, SidePanel>>(emptyPanels);
  const [submitting, setSubmitting] = useState(false);
  const requests = useRef({ paper: { context: 0, chunks: 0 }, run: { context: 0, chunks: 0 } });
  const activeKeyRef = useRef<ComparisonFieldKey | undefined>(undefined);

  function resetPanels() {
    for (const side of ["paper", "run"] as const) {
      requests.current[side].context += 1;
      requests.current[side].chunks += 1;
    }
    setPanels(emptyPanels());
  }

  function patchPanel(side: EvidenceSide, patch: Partial<SidePanel>) {
    setPanels((previous) => ({ ...previous, [side]: { ...previous[side], ...patch } }));
  }

  useEffect(() => {
    setFieldFilter("all");
    setActiveKey(preferredFieldKey(comparison));
    setSubmitting(false);
    resetPanels();
  }, [comparison.id]);

  const attentionCount = comparison.fields.filter((field) => field.status !== "aligned").length;
  const unresolvedFields = comparison.fields.filter((field) => field.review_status === "unresolved");
  const visibleFields = fieldFilter === "all"
    ? comparison.fields
    : fieldFilter === "attention"
      ? comparison.fields.filter((field) => field.status !== "aligned")
      : unresolvedFields;

  const active = visibleFields.find((field) => field.key === activeKey) ?? visibleFields[0];
  activeKeyRef.current = active?.key;
  const activeIndex = active ? visibleFields.findIndex((field) => field.key === active.key) : -1;
  const savedField = active ? savedComparison?.fields.find((field) => field.key === active.key) : undefined;
  const confirmed = comparison.fields.filter((field) => field.review_status === "confirmed").length;
  const pending = comparison.fields.length - confirmed - unresolvedFields.length;
  const totalFields = comparison.fields.length || 1;
  const valueField = comparison.fields.find((field) => field.key === "value");
  const final = comparison.status === "confirmed";
  const comparability = comparison.comparability;
  const legacyBlocked = !comparability && coreKeys.some((key) => {
    const field = comparison.fields.find((item) => item.key === key);
    return !field || field.status !== "aligned";
  });
  const targetEntries = [
    ["模型", comparison.target?.model],
    ["表号", comparison.target?.table],
    ["限定条件", comparison.target?.qualifier],
  ].filter(([, entry]) => typeof entry === "string" && entry.trim().length > 0);
  const fieldSaving = !!active && savingField === active.key;
  const hasIncompleteEvidence = !!active
    && (evidenceIncomplete(active.paper) || evidenceIncomplete(active.run));
  const canConfirm = !final && pending === 0 && !hasUnsavedChanges && !busy
    && savingField === undefined && !submitting;

  function selectField(key: ComparisonFieldKey) {
    if (key === active?.key) return;
    setActiveKey(key);
    resetPanels();
  }

  function stepField(delta: -1 | 1) {
    if (!visibleFields.length || activeIndex < 0) return;
    const next = visibleFields[(activeIndex + delta + visibleFields.length) % visibleFields.length];
    if (next) selectField(next.key);
  }

  function changeFilter(next: FieldFilter) {
    if (next === fieldFilter) return;
    setFieldFilter(next);
    const fields = next === "all"
      ? comparison.fields
      : next === "attention"
        ? comparison.fields.filter((field) => field.status !== "aligned")
        : unresolvedFields;
    setActiveKey(fields.some((field) => field.key === active?.key) ? active?.key : fields[0]?.key);
    resetPanels();
  }

  function jumpToField(reference: string) {
    const key = fieldKeyFor(comparison, reference);
    if (!key) return;
    setFieldFilter("all");
    setActiveKey(key);
    resetPanels();
  }

  async function loadChunks(side: EvidenceSide, query: string) {
    if (!active) return;
    const requestId = ++requests.current[side].chunks;
    const suffix = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : "";
    patchPanel(side, { chunksLoading: true, chunksError: "", chunks: [], selectionError: "" });
    try {
      const chunks = await api<ComparisonSourceChunk[]>(
        `/research/comparisons/${comparison.id}/source-chunks/${side}${suffix}`,
      );
      if (requests.current[side].chunks === requestId) patchPanel(side, { chunks });
    } catch (reason) {
      if (requests.current[side].chunks === requestId) {
        patchPanel(side, { chunksError: reason instanceof Error ? reason.message : "读取所选来源文本片段失败" });
      }
    } finally {
      if (requests.current[side].chunks === requestId) patchPanel(side, { chunksLoading: false });
    }
  }

  function toggleEditor(side: EvidenceSide) {
    if (!active) return;
    const panel = panels[side];
    patchPanel(side, { editorOpen: !panel.editorOpen });
    if (!panel.editorOpen && !panel.chunks.length && !panel.chunksLoading && !panel.chunksError) void loadChunks(side, panel.query);
  }

  function localContext(side: EvidenceSide, chunk: ComparisonSourceChunk) {
    return {
      filename: side === "paper" ? comparison.paper_name : comparison.run_name,
      chunk_id: chunk.chunk_id,
      ordinal: chunk.ordinal,
      content: chunk.content,
      page_number: null,
      pending: true,
    };
  }

  async function openContext(side: EvidenceSide) {
    if (!active) return;
    const panel = panels[side];
    if (panel.context) {
      patchPanel(side, { context: undefined });
      return;
    }
    const chunkId = active[side].chunk_id;
    if (chunkId === null) return;
    patchPanel(side, { contextError: "" });
    const local = panel.chunks.find((chunk) => chunk.chunk_id === chunkId);
    if (local && chunkId !== savedField?.[side].chunk_id) return patchPanel(side, { context: localContext(side, local) });
    const requestId = ++requests.current[side].context;
    patchPanel(side, { contextLoading: true });
    try {
      const data = await api<ComparisonEvidenceContext>(
        `/research/comparisons/${comparison.id}/evidence/${side}/${active.key}`,
      );
      if (requests.current[side].context === requestId) patchPanel(side, { context: data });
    } catch (reason) {
      if (requests.current[side].context === requestId) {
        patchPanel(side, { contextError: reason instanceof Error ? reason.message : "原文片段读取失败" });
      }
    } finally {
      if (requests.current[side].context === requestId) patchPanel(side, { contextLoading: false });
    }
  }

  function applyExcerpt(side: EvidenceSide, text: string) {
    if (!active) return;
    const chunk = panels[side].chunks.find((item) => item.chunk_id === active[side].chunk_id);
    const clean = text.trim();
    if (!chunk || !clean) return;
    if (clean.length > 500) return patchPanel(side, { selectionError: `引用摘录最多 500 字，当前 ${clean.length} 字，请缩短选区。` });
    patchPanel(side, { selectionError: "" });
    onEdit(active.key, { [side]: { ...active[side], chunk_id: chunk.chunk_id, excerpt: clean } });
  }

  function chooseChunk(side: EvidenceSide, chunk: ComparisonSourceChunk) {
    if (!active) return;
    const existing = active[side].excerpt;
    const keep = existing?.trim() && normalizeText(chunk.content).includes(normalizeText(existing)) ? existing : null;
    patchPanel(side, { selectionError: "", contextError: "", ...(panels[side].context ? { context: localContext(side, chunk) } : {}) });
    onEdit(active.key, { [side]: { ...active[side], chunk_id: chunk.chunk_id, excerpt: keep } });
  }

  function captureSelection(side: EvidenceSide, container: HTMLElement) {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (!container.contains(range.commonAncestorContainer)) return;
    const text = selection.toString().trim();
    if (!text) return;
    if (text.length > 500) return patchPanel(side, { selectionError: `选中的文字有 ${text.length} 字，摘录最多 500 字。` });
    applyExcerpt(side, text);
  }

  function clearReference(side: EvidenceSide) {
    if (!active) return;
    requests.current[side].context += 1;
    onEdit(active.key, { [side]: { ...active[side], excerpt: null, chunk_id: null } });
    patchPanel(side, { context: undefined, contextLoading: false, contextError: "", selectionError: "" });
  }

  async function review(status: Exclude<ReviewStatus, "pending">) {
    if (!active || submitting) return;
    const submittedKey = active.key;
    setSubmitting(true);
    try {
      const result = await onReview(active, status);
      if (result === null || activeKeyRef.current !== submittedKey) return;
      const pendingKeys = new Set([...comparison.fields, ...(result?.fields ?? [])]
        .filter((field) => field.review_status === "pending").map((field) => field.key));
      pendingKeys.delete(submittedKey);
      const start = comparison.fields.findIndex((field) => field.key === submittedKey);
      const nextKey = [...comparison.fields.slice(start + 1), ...comparison.fields.slice(0, start)]
        .find((field) => pendingKeys.has(field.key))?.key;
      resetPanels();
      if (nextKey) { setFieldFilter("all"); setActiveKey(nextKey); } else setActiveKey(submittedKey);
    } finally {
      setSubmitting(false);
    }
  }

  async function confirm() {
    if (!canConfirm) return;
    setSubmitting(true);
    try { await onConfirm(); } finally { setSubmitting(false); }
  }

  const verdict = comparability ? comparabilityCopy[comparability.status] : undefined;
  const VerdictIcon = verdict?.Icon ?? ShieldAlert;

  return <section aria-label="检查论文与实验结果" className="space-y-5">
    {/* Header & Review Progress */}
    <div className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-2xs sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <button type="button" onClick={onBack} disabled={busy || savingField !== undefined} className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 transition-colors hover:text-blue-700 disabled:opacity-40"><ArrowLeft className="size-3.5" />返回列表</button>
          <h2 className="mt-2 break-words text-xl font-semibold text-slate-900">核验 #{comparison.id} · {comparison.metric}</h2>
          {targetEntries.length > 0 && <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-500">
            {targetEntries.map(([label, entry]) => <div key={label}><dt className="inline">{label}：</dt><dd className="inline font-medium text-slate-800">{entry}</dd></div>)}
          </dl>}
        </div>
        <span className={cn("shrink-0 rounded-full px-3 py-1.5 text-xs font-medium", final ? "bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200/80" : "bg-blue-50 text-blue-700 ring-1 ring-inset ring-blue-200/80")}>{final ? "已人工确认" : "等待人工复核"}</span>
      </div>

      {/* Progress meter */}
      <div className="mt-5 border-t border-slate-100 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600" aria-label="复核进度">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
            <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-emerald-500" aria-hidden="true" />已核实 <strong className="tabular-nums text-slate-900">{confirmed}</strong></span>
            <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-amber-500" aria-hidden="true" />未解决 <strong className="tabular-nums text-amber-700">{unresolvedFields.length}</strong></span>
            <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-blue-500" aria-hidden="true" />待复核 <strong className="tabular-nums text-blue-700">{pending}</strong></span>
          </div>
          <span className="tabular-nums text-slate-500">共 {comparison.fields.length} 项</span>
        </div>
        <div className="mt-2.5 flex h-2 w-full overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
          {confirmed > 0 && <div className="bg-emerald-500 transition-[width] duration-300" style={{ width: `${(confirmed / totalFields) * 100}%` }} />}
          {unresolvedFields.length > 0 && <div className="bg-amber-400 transition-[width] duration-300" style={{ width: `${(unresolvedFields.length / totalFields) * 100}%` }} />}
          {pending > 0 && <div className="bg-blue-500/25 transition-[width] duration-300" style={{ width: `${(pending / totalFields) * 100}%` }} />}
        </div>
      </div>
    </div>

    {/* Verdict & Key Metric Result Spotlight */}
    <div className={cn("grid gap-4", valueField && "lg:grid-cols-[minmax(0,1.25fr)_minmax(290px,0.75fr)]")}>
      {comparability && verdict ? <div role="status" className={cn("rounded-2xl border p-4 text-sm leading-6 sm:p-5", verdict.box)}>
        <div className="flex items-start gap-3">
          <VerdictIcon className={cn("mt-0.5 size-5 shrink-0", verdict.iconColor)} />
          <div className="min-w-0 flex-1">
            <strong className="block text-base font-semibold">{verdict.title}</strong>
            {comparability.reasons.length > 0 && <ul className="mt-3 space-y-2 text-xs leading-5">
              {comparability.reasons.map((reason, index) => {
                const key = fieldKeyFor(comparison, reason.field);
                return <li key={`${reason.field}-${reason.kind}-${index}`} className="flex flex-wrap items-start gap-2 rounded-xl bg-white/75 px-3 py-2">
                  <span className={cn(
                    "shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-semibold",
                    reason.kind === "conflict" ? "bg-red-100 text-red-800"
                      : reason.kind === "uncertain" ? "bg-sky-100 text-sky-800"
                        : "bg-amber-100 text-amber-800",
                  )}>{reason.kind === "conflict" ? "冲突" : reason.kind === "uncertain" ? "疑点" : "缺项"}</span>
                  <span className="min-w-0 flex-1 break-words text-slate-800">{reason.message}</span>
                  {key && <button type="button" onClick={() => jumpToField(reason.field)} className="shrink-0 font-semibold text-blue-700 hover:underline">查看该项</button>}
                </li>;
              })}
            </ul>}
          </div>
        </div>
      </div> : <div role="status" className={cn("flex items-start gap-3 rounded-2xl border p-4 text-sm leading-6 sm:p-5", legacyBlocked ? "border-amber-200 bg-amber-50/70 text-amber-950" : "border-blue-200 bg-blue-50/60 text-blue-950")}>
        <ShieldAlert className={cn("mt-0.5 size-5 shrink-0", legacyBlocked ? "text-amber-600" : "text-blue-600")} />
        <div>
          <strong className="block text-base font-semibold">{legacyBlocked ? "实验条件存在差异或尚未核实" : "已找到的关键条件一致，仍需查看原文确认"}</strong>
          <p className="mt-1 text-xs leading-5 opacity-90">{legacyBlocked ? "实验条件有差异，或资料不够完整，暂时不能直接比较结果。" : "请检查论文中的结果是否属于你要核对的实验。"}{valueField && ` 结果比较：${comparisonLabels[valueField.status]}。`}</p>
        </div>
      </div>}

      {valueField && <button type="button" onClick={() => selectField("value")} className={cn("flex flex-col justify-between rounded-2xl border bg-white p-4 text-left shadow-2xs transition-[border-color,box-shadow] hover:border-blue-300 hover:shadow-xs sm:p-5", active?.key === "value" ? "border-blue-400 ring-2 ring-blue-500/15" : "border-slate-200/90")}>
        <div className="flex w-full items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-600">核心结果对照 · {valueField.label}</span>
          <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium", statusPillStyles[valueField.status])}>{comparisonLabels[valueField.status]}</span>
        </div>
        <div className="mt-4 grid w-full grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3">
          <div className="min-w-0 rounded-xl bg-slate-50 px-3 py-2.5">
            <span className="block text-[11px] font-medium text-slate-500">论文报告</span>
            <span className="mt-1 block break-words text-base font-semibold tabular-nums text-slate-900">{valueField.paper.value ?? "未提取"}</span>
          </div>
          <span className="text-xs font-semibold text-slate-400" aria-hidden="true">{valueField.status === "aligned" ? "=" : valueField.status === "mismatch" ? "≠" : "?"}</span>
          <div className={cn("min-w-0 rounded-xl px-3 py-2.5", valueField.status === "mismatch" ? "bg-amber-50/80" : "bg-slate-50")}>
            <span className="block text-[11px] font-medium text-slate-500">本地运行</span>
            <span className={cn("mt-1 block break-words text-base font-semibold tabular-nums", valueField.status === "mismatch" ? "text-amber-900" : "text-slate-900")}>{valueField.run.value ?? "未提取"}</span>
          </div>
        </div>
        {comparability?.numeric && <div className="mt-3 w-full rounded-xl border border-slate-200/80 bg-slate-50/80 px-3 py-2.5 text-xs leading-5 text-slate-600">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>单位：<strong className="font-medium text-slate-800">{comparability.numeric.unit === "percent" ? "%" : comparability.numeric.unit || "待确认"}</strong></span>
            <span>指标方向：<strong className="font-medium text-slate-800">{comparability.numeric.metric_direction === "higher_is_better" ? "越高越好" : comparability.numeric.metric_direction === "lower_is_better" ? "越低越好" : "待确认"}</strong></span>
            {comparability.numeric.mode !== "none" && comparability.numeric.delta && <span>
              {comparability.numeric.mode === "direct" ? "直接差值" : "参考差值"}（运行 − 论文）：
              <strong className="font-semibold tabular-nums text-slate-900">{comparability.numeric.delta}</strong>
              <span className="ml-1">{comparability.numeric.delta_unit === "percentage_points" ? "百分点" : comparability.numeric.delta_unit || ""}</span>
            </span>}
          </div>
          {comparability.numeric.mode === "reference" && <p className="mt-1 text-sky-800">存在次要疑点，该差值仅供核对参考。</p>}
          {comparability.numeric.note && <p className="mt-1 text-amber-800">{comparability.numeric.note}</p>}
        </div>}
        <span className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-blue-700">点击核对结果原文<ChevronRight className="size-3.5" /></span>
      </button>}
    </div>

    {/* Compact Source Pair Strip */}
    <section aria-label="本次核验的两份资料" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/90 bg-slate-50/70 px-4 py-3 sm:px-5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        <h3 className="text-xs font-semibold text-slate-600">本次使用的资料</h3>
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 font-medium text-slate-800"><FileText className="size-3.5 shrink-0 text-blue-600" /><span className="text-slate-500">论文来源：</span><span className="truncate">{comparison.paper_name}</span></span>
          <ArrowRight className="hidden size-3.5 shrink-0 text-slate-400 sm:block" aria-hidden="true" />
          <span className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-slate-200/80 bg-white px-2.5 py-1.5 font-medium text-slate-800"><FileText className="size-3.5 shrink-0 text-emerald-600" /><span className="text-slate-500">本地运行摘要：</span><span className="truncate">{comparison.run_name}</span></span>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-4 text-xs font-medium">
        <Link to="/sources" className="inline-flex items-center gap-1 text-slate-600 hover:text-blue-700 hover:underline">资料库<ChevronRight className="size-3.5" /></Link>
        <Link to={`/research?document=${comparison.paper_document_id}&document=${comparison.run_document_id}`} className="inline-flex items-center gap-1 text-blue-700 hover:underline">带着这两份资料继续研究<ChevronRight className="size-3.5 shrink-0" /></Link>
      </div>
    </section>

    <ComparisonCharts
      comparison={comparison}
      chart={chart}
      onChange={onChartChange}
      onSave={onChartSave}
      saving={chartSaving}
      dirty={chartDirty}
      error={chartError}
      notice={chartNotice}
      final={final}
    />

    {/* Master-Detail Comparison Workbench */}
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(380px,0.92fr)_minmax(0,1.08fr)]">
      {/* Left: Full Comparison Matrix */}
      <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white shadow-2xs">
        <div className="border-b border-slate-100 px-4 py-4 sm:px-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">核对实验条件和结果</h3>
            </div>
            <div role="group" aria-label="筛选核对内容" className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5">
              <button type="button" aria-pressed={fieldFilter === "all"} onClick={() => changeFilter("all")} className={cn("rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors", fieldFilter === "all" ? "bg-white text-slate-900 shadow-2xs" : "text-slate-600 hover:text-slate-900")}>全部</button>
              <button type="button" aria-pressed={fieldFilter === "attention"} onClick={() => changeFilter("attention")} className={cn("rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors", fieldFilter === "attention" ? "bg-white text-amber-800 shadow-2xs" : "text-slate-600 hover:text-slate-900")}>差异/待查{attentionCount > 0 && <span className="ml-1 tabular-nums text-slate-400">{attentionCount}</span>}</button>
              <button type="button" aria-pressed={fieldFilter === "unresolved"} onClick={() => changeFilter("unresolved")} className={cn("rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors", fieldFilter === "unresolved" ? "bg-white text-amber-800 shadow-2xs" : "text-slate-600 hover:text-slate-900")}>未解决{unresolvedFields.length > 0 && <span className="ml-1 tabular-nums text-amber-600">{unresolvedFields.length}</span>}</button>
            </div>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/90 text-xs text-slate-500">
                <th scope="col" className="w-[28%] px-4 py-2.5 font-medium">核对内容</th>
                <th scope="col" className="px-3 py-2.5 font-medium">论文报告 vs 本地运行</th>
                <th scope="col" className="w-[22%] px-3 py-2.5 text-right font-medium">状态</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleFields.map((field) => {
                const isActive = field.key === active?.key;
                const isMismatch = field.status === "mismatch";
                return <tr
                  key={field.key}
                  onClick={() => selectField(field.key)}
                  className={cn(
                    "cursor-pointer transition-colors",
                    isActive ? "bg-blue-50/85" : isMismatch ? "bg-amber-50/40 hover:bg-amber-50/65" : "hover:bg-slate-50/90",
                  )}
                >
                  <th scope="row" className={cn("px-4 py-3 text-left align-top font-medium", isActive ? "border-l-3 border-l-blue-600" : isMismatch ? "border-l-3 border-l-amber-500" : "border-l-3 border-l-transparent")}>
                    <button type="button" aria-pressed={isActive} onClick={(event) => { event.stopPropagation(); selectField(field.key); }} className="text-left text-xs font-semibold text-slate-900 hover:text-blue-700 sm:text-sm">
                      {field.label}
                    </button>
                    <span className={cn("mt-1 block text-[11px] font-medium", reviewTextStyles[field.review_status])}>{reviewLabels[field.review_status]}</span>
                  </th>
                  <td className="px-3 py-3 align-top">
                    <div className="space-y-1.5 text-xs leading-5">
                      <div className="flex items-baseline gap-2">
                        <span className="w-7 shrink-0 text-[11px] font-medium text-slate-500">论文</span>
                        <span className="min-w-0 flex-1 break-words text-slate-900">{field.paper.value ?? "—"}</span>
                      </div>
                      <div className="flex items-baseline gap-2">
                        <span className="w-7 shrink-0 text-[11px] font-medium text-slate-500">本地</span>
                        <span className={cn("min-w-0 flex-1 break-words", isMismatch ? "font-semibold text-amber-900" : "text-slate-900")}>{field.run.value ?? "—"}</span>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-3 text-right align-top">
                    <span className={cn("inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium", statusPillStyles[field.status])}>{comparisonLabels[field.status]}</span>
                  </td>
                </tr>;
              })}
              {visibleFields.length === 0 && <tr><td colSpan={3} className="px-4 py-10 text-center text-sm text-slate-500">当前筛选下没有需要处理的内容。</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {/* Right: Sticky Side-by-Side Evidence Inspector */}
      {active ? <div className="rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs sm:p-6 xl:sticky xl:top-20" aria-label="当前内容的原文和确认">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold text-slate-900">{active.label} · 查看来源与复核</h3>
              <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium", statusPillStyles[active.status])}>{comparisonLabels[active.status]}</span>
            </div>
            <p className={cn("mt-1 text-xs font-medium", reviewTextStyles[active.review_status])}>复核状态：{reviewLabels[active.review_status]}</p>
          </div>
          {visibleFields.length > 1 && <div className="flex items-center gap-1">
            <button type="button" onClick={() => stepField(-1)} aria-label="上一项" className="rounded-lg border border-slate-200 p-1.5 text-slate-600 transition-colors hover:bg-slate-50"><ChevronLeft className="size-4" /></button>
            <span className="px-1.5 text-xs tabular-nums text-slate-500">{activeIndex + 1}/{visibleFields.length}</span>
            <button type="button" onClick={() => stepField(1)} aria-label="下一项" className="rounded-lg border border-slate-200 p-1.5 text-slate-600 transition-colors hover:bg-slate-50"><ChevronRight className="size-4" /></button>
          </div>}
        </div>

        {reviewError && <p role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm leading-5 text-red-700">{reviewError}</p>}
        {reviewNotice && <p role="status" className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm leading-5 text-emerald-800">{reviewNotice}</p>}

        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {(["paper", "run"] as const).map((side) => {
            const evidence = active[side];
            const panel = panels[side];
            const dirty = !!savedField && (evidence.excerpt !== savedField[side].excerpt || evidence.chunk_id !== savedField[side].chunk_id);
            const chunk = panel.chunks.find((item) => item.chunk_id === evidence.chunk_id);
            const incomplete = evidenceIncomplete(evidence);
            return <div key={side} className="min-w-0 rounded-xl border border-slate-200/90 bg-slate-50/40 p-3.5">
              <label className="text-xs font-semibold text-slate-800">{side === "paper" ? "论文中的记录" : "本地实验的记录"}
                <input value={evidence.value ?? ""} onChange={(event) => onEdit(active.key, { [side]: { ...evidence, value: event.target.value || null } })} disabled={final || fieldSaving} aria-label={`${active.label} · ${sideLabel(side)}记录值`} className="mt-1.5 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-normal text-slate-900 outline-none transition-colors focus:border-blue-400 focus:ring-3 focus:ring-blue-500/10 disabled:bg-slate-100/70" placeholder="资料不足或尚未找到" />
              </label>

              <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-slate-600">{dirty ? "待保存的新依据" : panel.contextError || evidence.chunk_id === null ? "历史摘录" : "原文摘录"}</p>
                {dirty && <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700">尚未保存</span>}
              </div>

              <blockquote className={cn("mt-1.5 min-h-16 break-words rounded-xl p-3 text-xs leading-6", dirty ? "border border-blue-200 bg-blue-50/60 text-slate-900" : "border border-slate-200/70 bg-white text-slate-700")}>
                {evidence.excerpt ?? (evidence.chunk_id !== null ? "已选择片段，尚未选取要引用的原文。" : "未找到可核实的原文摘录。")}
              </blockquote>

              {incomplete && <p role="alert" className="mt-2 rounded-xl bg-amber-50 p-2.5 text-xs leading-5 text-amber-800">已选择片段，请先选取要引用的原文，或清除引用。</p>}

              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                {evidence.chunk_id !== null ? <button type="button" disabled={panel.contextLoading} onClick={() => { void openContext(side); }} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-700 disabled:opacity-50"><Search className="size-3.5" />{panel.context ? "收起原文" : panel.contextError ? "重试查看原文" : "查看原文"}</button>
                  : <span className="text-xs text-slate-500">{evidence.excerpt ? "来源位置未知" : "无来源片段"}</span>}
                {!final && <button type="button" onClick={() => toggleEditor(side)} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-700">{panel.editorOpen ? "收起原文修改" : "修改引用的原文"}</button>}
              </div>

              {/* Inline Context Panel right inside the corresponding side */}
              {(panel.context || panel.contextLoading || panel.contextError) && <div className="mt-3 rounded-xl border border-blue-200/80 bg-blue-50/40 p-3" aria-label={`${sideLabel(side)}原文上下文`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-slate-800">{sideLabel(side)}原文上下文</p>
                  {panel.context && <button type="button" onClick={() => patchPanel(side, { context: undefined })} className="text-xs font-medium text-blue-700 hover:underline">收起</button>}
                </div>
                {panel.contextLoading && <p role="status" className="mt-2 flex items-center gap-2 text-xs text-slate-600"><LoaderCircle className="size-4 animate-spin text-blue-600" />正在读取原文片段…</p>}
                {panel.contextError && <p role="alert" className="mt-2 rounded-lg bg-amber-50 p-2 text-xs leading-5 text-amber-800">无法打开原文：{panel.contextError}。已保存的历史摘录仍保留在记录中。</p>}
                {panel.context && <>
                  <p className="mt-1.5 break-all text-xs leading-5 text-slate-600">{panel.context.filename}{panel.context.page_number ? ` · PDF 第 ${panel.context.page_number} 页（已定位）` : ""} · 第 {panel.context.ordinal + 1} 段</p>
                  <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-slate-200/70 bg-white p-3 text-xs leading-6 text-slate-800">{highlightExcerpt(panel.context.content, active?.[side].excerpt ?? null)}</pre>
                  {(panel.context.pending || panel.context.filename.toLowerCase().endsWith(".pdf")) && (
                    <p className="mt-2 text-xs leading-5 text-slate-500">
                      {panel.context.pending ? "新引用将在保存时核查。"
                        : panel.context.page_number ? "页码由摘录与 PDF 文本匹配得到。"
                          : "这段摘录未能唯一匹配到 PDF 页码。"}
                    </p>
                  )}
                </>}
              </div>}

              {panel.editorOpen && !final && <div className="mt-3 space-y-2.5 rounded-xl border border-blue-200/80 bg-white p-3">
                <textarea value={evidence.excerpt ?? ""} rows={3} maxLength={500} onChange={(event) => onEdit(active.key, { [side]: { ...evidence, excerpt: event.target.value || null } })} disabled={fieldSaving} className="w-full resize-y rounded-lg border border-slate-200 bg-white p-2.5 text-xs leading-5 text-slate-800 outline-none focus:border-blue-400 disabled:bg-slate-50" placeholder="从下方资料片段中选取或复制一段原文" />
                <p className="text-xs leading-5 text-slate-500">请使用所选资料中确实存在的原文；更换片段后需重新选取引用内容。</p>
                <div className="flex flex-wrap gap-2">
                  <input value={panel.query} onChange={(event) => patchPanel(side, { query: event.target.value })} onKeyDown={(event) => { if (event.key === "Enter" && panel.query.trim().length >= 2) { event.preventDefault(); void loadChunks(side, panel.query); } }} disabled={panel.chunksLoading || fieldSaving} maxLength={120} aria-label={`搜索${sideLabel(side)}文本片段`} placeholder="搜索这份资料，例如 ImageNet-1K" className="min-w-36 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs outline-none focus:border-blue-400 disabled:bg-slate-50" />
                  <button type="button" disabled={panel.query.trim().length < 2 || panel.chunksLoading || fieldSaving} onClick={() => void loadChunks(side, panel.query)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40">搜索</button>
                  <button type="button" disabled={panel.chunksLoading || fieldSaving} onClick={() => { patchPanel(side, { query: "" }); void loadChunks(side, ""); }} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40">浏览资料片段</button>
                  {(evidence.excerpt || evidence.chunk_id !== null) && <button type="button" disabled={fieldSaving} onClick={() => clearReference(side)} className="rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40">清除引用</button>}
                </div>
                {panel.chunksLoading && <p role="status" className="text-xs text-slate-500">正在查找所选来源…</p>}
                {panel.chunksError && <p role="alert" className="rounded-lg bg-amber-50 p-2 text-xs text-amber-800">{panel.chunksError}</p>}
                {!panel.chunksLoading && !panel.chunksError && panel.chunks.length === 0 && <p className="text-xs text-slate-500">没有匹配的文本片段。</p>}
                <div className="max-h-64 space-y-2 overflow-y-auto">
                  {panel.chunks.map((item) => <details key={item.chunk_id} className="rounded-lg border border-slate-200 bg-slate-50/50 p-2">
                    <summary className="cursor-pointer text-xs font-medium text-slate-700">资料中的第 {item.ordinal + 1} 段</summary>
                    <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-white p-2 text-xs leading-5 text-slate-700">{item.content}</pre>
                    <button type="button" disabled={fieldSaving} onClick={() => chooseChunk(side, item)} className="mt-2 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40">选择此片段</button>
                  </details>)}
                </div>
                {chunk && <div className="rounded-lg border border-blue-200 bg-blue-50/30 p-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-slate-700">已选片段 · 第 {chunk.ordinal + 1} 段</p>
                    <button type="button" disabled={fieldSaving || chunk.content.trim().length > 500} onClick={() => { const text = chunk.content.trim(); if (text.length > 500) patchPanel(side, { selectionError: `该片段有 ${text.length} 字，超过 500 字上限，请划选引用文字。` }); else applyExcerpt(side, text); }} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40">引用整段</button>
                  </div>
                  <pre tabIndex={0} onMouseUp={(event) => captureSelection(side, event.currentTarget)} onKeyUp={(event) => captureSelection(side, event.currentTarget)} onTouchEnd={(event) => captureSelection(side, event.currentTarget)} className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-white p-2 text-xs leading-5 text-slate-700">{highlightExcerpt(chunk.content, evidence.excerpt)}</pre>
                  <p className="mt-2 text-xs leading-5 text-slate-500">在片段中划选文字即可更新待保存摘录。</p>
                  {panel.selectionError && <p role="alert" className="mt-2 rounded-lg bg-amber-50 p-2 text-xs leading-5 text-amber-800">{panel.selectionError}</p>}
                </div>}
              </div>}
            </div>;
          })}
        </div>

        <div className="mt-4 border-t border-slate-100 pt-4">
          <label className="block text-xs font-semibold text-slate-700">人工复核备注（可选）
            <textarea value={active.note} rows={2} maxLength={1000} onChange={(event) => onEdit(active.key, { note: event.target.value })} disabled={final || fieldSaving} placeholder="例如：论文使用测试集，本地使用验证集，暂时不能直接比较。" className="mt-1.5 w-full resize-y rounded-xl border border-slate-200 p-3 text-sm font-normal text-slate-900 outline-none focus:border-blue-400 focus:ring-3 focus:ring-blue-500/10 disabled:bg-slate-50" />
          </label>
          {!final && <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" disabled={busy || savingField !== undefined || submitting || hasIncompleteEvidence} onClick={() => { void review("confirmed"); }} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-xs transition-colors hover:bg-blue-700 disabled:opacity-40"><Check className="size-4" />确认并继续</button>
            <button type="button" disabled={busy || savingField !== undefined || submitting || hasIncompleteEvidence} onClick={() => { void review("unresolved"); }} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-40"><HelpCircle className="size-4 text-amber-600" />标记未解决</button>
          </div>}
          {final && <p className="mt-3 inline-flex items-center gap-2 text-xs font-medium text-emerald-700"><CheckCircle2 className="size-4" />此记录已确认，内容只能查看。</p>}
        </div>
      </div> : <div className="rounded-2xl border border-slate-200/90 bg-white p-8 text-center text-sm text-slate-500">当前筛选下没有待处理内容。</div>}
    </div>

    {/* Final Archive & Confirmation Footer */}
    <div className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-2xs sm:p-6">
      {unresolvedFields.length > 0 && <div className="mb-4 rounded-xl border border-amber-200/80 bg-amber-50/70 p-3.5">
        <p className="text-xs font-semibold text-amber-950">{final ? "已保留的未解决问题" : "归档前仍需保留的未解决问题"}</p>
        <ul className="mt-2 space-y-1.5 text-xs leading-5 text-amber-900">
          {unresolvedFields.map((field) => {
            const reason = comparability?.reasons.find((item) => matchesField(field, item.field));
            return <li key={field.key}><strong>{field.label}</strong>：{field.note.trim() || reason?.message || `${comparisonLabels[field.status]}（论文：${field.paper.value ?? "—"}；本地：${field.run.value ?? "—"}）`}</li>;
          })}
        </ul>
      </div>}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-sm font-semibold text-slate-900">{final ? "核验结果已确认" : pending ? `还有 ${pending} 项内容待确认` : hasUnsavedChanges ? "还有尚未保存的修改" : unresolvedFields.length ? `所有内容均已检查，仍有 ${unresolvedFields.length} 项未解决` : "所有内容均已检查"}</p>
          <p className="mt-1 text-xs text-slate-500">{final ? "记录已归档，当前为只读。" : "最终确认后记录将转为只读。"}</p>
        </div>
        {!final && <button type="button" disabled={!canConfirm} onClick={() => { void confirm(); }} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-blue-700 disabled:opacity-40"><CheckCircle2 className="size-4" />确认并保存摘要</button>}
      </div>
    </div>
  </section>;
}

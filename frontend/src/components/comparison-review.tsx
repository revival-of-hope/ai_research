import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FilePlus2,
  FileText,
  HelpCircle,
  LoaderCircle,
  Search,
  ShieldAlert,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { api } from "@/lib/api";
import { ComparisonCharts } from "@/components/comparison-charts";
import {
  comparisonDocumentIds,
  comparisonExtraDocumentIds,
  comparisonResearchHref,
  type Comparison,
  type ComparisonChart,
  type ComparisonEvidence,
  type ComparisonEvidenceContext,
  type ComparisonField,
  type ComparisonFieldKey,
  type ComparisonSourceChunk,
  type ReviewStatus,
} from "@/lib/comparison";
import type { SourceDocument } from "@/lib/types";
import { cn } from "@/lib/utils";

type EvidenceSide = "paper" | "run";
type FieldFilter = "all" | "attention" | "unresolved";
type SidePanel = {
  context?: ComparisonEvidenceContext & { pending?: boolean };
  contextLoading: boolean;
  contextError: string;
  editorOpen: boolean;
  documentId?: number;
  chunks: ComparisonSourceChunk[];
  query: string;
  chunksLoading: boolean;
  chunksError: string;
  selectionError: string;
};
type MaterialPreview = {
  side: EvidenceSide;
  documentId: number;
  loading: boolean;
  error: string;
  chunks: ComparisonSourceChunk[];
};

type Props = {
  comparison: Comparison;
  savedComparison?: Comparison;
  documents?: SourceDocument[];
  hasUnsavedChanges?: boolean;
  onBack: () => void;
  onEdit: (key: ComparisonFieldKey, change: Partial<ComparisonField>) => void;
  onDiscardField?: (key: ComparisonFieldKey) => void;
  onSaveField?: (row: ComparisonField) => Promise<Comparison>;
  onReview: (row: ComparisonField, status: Exclude<ReviewStatus, "pending">) => Promise<Comparison | null> | void;
  onConfirm: () => Promise<Comparison | null> | void;
  busy: boolean;
  savingField?: ComparisonFieldKey;
  reviewError?: string;
  reviewNotice?: string;
  onReplaceRun?: () => void;
  onAttachMaterials?: (side: EvidenceSide, documentIds: number[]) => Promise<Comparison>;
  onUploadMaterials?: (side: EvidenceSide, files: File[]) => Promise<Comparison>;
  askHref?: string;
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
  const reasons = (comparison.comparability?.reasons ?? [])
    .map((reason) => fieldKeyFor(comparison, reason.field))
    .filter((key): key is ComparisonFieldKey => key !== undefined);
  return reasons.find((key) => pendingKeys.has(key))
    ?? pending.find((field) => field.status !== "aligned")?.key
    ?? pending[0]?.key
    ?? reasons[0]
    ?? comparison.fields.find((field) => field.status !== "aligned")?.key
    ?? comparison.fields[0]?.key;
}

function locationText(location: {
  page_number?: number | null;
  section?: string | null;
  table_label?: string | null;
  figure_label?: string | null;
  location?: Record<string, string> | null;
}) {
  return [
    location.page_number ? `第 ${location.page_number} 页` : "",
    location.section || "",
    location.table_label || "",
    location.figure_label || "",
    ...Object.values(location.location ?? {}).filter((value) => typeof value === "string" && value.trim()),
  ].filter(Boolean).join(" · ");
}

export function ComparisonReview({
  comparison, savedComparison, documents = [], hasUnsavedChanges = false,
  onBack, onEdit, onDiscardField, onSaveField, onReview, onConfirm, busy, savingField,
  reviewError, reviewNotice, onReplaceRun, onAttachMaterials, onUploadMaterials, askHref,
  chart, onChartChange, onChartSave, chartSaving, chartDirty, chartError, chartNotice,
}: Props) {
  const [activeKey, setActiveKey] = useState<ComparisonFieldKey | undefined>(() => preferredFieldKey(comparison));
  const [fieldFilter, setFieldFilter] = useState<FieldFilter>("all");
  const [panels, setPanels] = useState<Record<EvidenceSide, SidePanel>>(emptyPanels);
  const [submitting, setSubmitting] = useState(false);
  const [conditionsOpen, setConditionsOpen] = useState(false);
  const [extrasOpen, setExtrasOpen] = useState(false);
  const [chartOpen, setChartOpen] = useState(false);
  const [materialsOpen, setMaterialsOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [editingKey, setEditingKey] = useState<ComparisonFieldKey>();
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState("");
  const [editNotice, setEditNotice] = useState("");
  const [materialSelection, setMaterialSelection] = useState<Record<EvidenceSide, number[]>>({ paper: [], run: [] });
  const [materialSaving, setMaterialSaving] = useState<EvidenceSide>();
  const [materialsError, setMaterialsError] = useState("");
  const [materialsNotice, setMaterialsNotice] = useState("");
  const [materialPreview, setMaterialPreview] = useState<MaterialPreview>();
  const requests = useRef({ paper: { context: 0, chunks: 0 }, run: { context: 0, chunks: 0 } });
  const activeKeyRef = useRef<ComparisonFieldKey | undefined>(undefined);
  const conditionsRef = useRef<HTMLDetailsElement>(null);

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
    setConditionsOpen(false);
    setExtrasOpen(false);
    setChartOpen(false);
    setMaterialsOpen(false);
    setReviewOpen(false);
    setEditingKey(undefined);
    setEditSaving(false);
    setEditError("");
    setEditNotice("");
    setMaterialSelection({ paper: [], run: [] });
    setMaterialSaving(undefined);
    setMaterialsError("");
    setMaterialsNotice("");
    setMaterialPreview(undefined);
    resetPanels();
  }, [comparison.id]);

  const attentionCount = comparison.fields.filter((field) => field.status !== "aligned").length;
  const unresolvedFields = comparison.fields.filter((field) => field.review_status === "unresolved");
  const extraConditions = comparison.extra_conditions ?? [];
  const unresolvedExtras = extraConditions.filter((item) => item.review_status === "unresolved");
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
  const processed = confirmed + unresolvedFields.length;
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
  const editing = !!active && editingKey === active.key;
  const hasIncompleteEvidence = !!active
    && (evidenceIncomplete(active.paper) || evidenceIncomplete(active.run));
  const canConfirm = !final && pending === 0 && !hasUnsavedChanges && !busy
    && savingField === undefined && !submitting && !materialSaving;

  const verdict = comparability ? comparabilityCopy[comparability.status] : undefined;
  const VerdictIcon = verdict?.Icon ?? ShieldAlert;
  const reasons = comparability?.reasons ?? [];
  const primaryReason = reasons.find((reason) => reason.kind === "conflict") ?? reasons[0];
  const summaryKey = primaryReason ? fieldKeyFor(comparison, primaryReason.field) : undefined;
  const summaryField = comparison.fields.find((field) => field.key === (summaryKey ?? valueField?.key ?? active?.key))
    ?? valueField
    ?? active;
  const primaryDocumentIds = {
    paper: comparison.paper_document_id,
    run: comparison.run_document_id,
  };

  function documentName(side: EvidenceSide, documentId?: number | null) {
    const resolved = documentId ?? primaryDocumentIds[side];
    const fromLibrary = documents.find((document) => document.id === resolved)?.filename;
    if (fromLibrary) return fromLibrary;
    if (resolved === primaryDocumentIds[side]) return side === "paper" ? comparison.paper_name : comparison.run_name;
    return comparison.materials?.find((material) => material.document_id === resolved)?.filename
      ?? `资料 #${resolved}`;
  }

  function sideDocumentIds(side: EvidenceSide) {
    return comparisonDocumentIds(comparison, side);
  }

  function sideSelectableDocuments(side: EvidenceSide) {
    const attached = new Set(sideDocumentIds(side));
    return documents.filter((document) => document.status === "ready" && !attached.has(document.id));
  }

  function selectField(key: ComparisonFieldKey) {
    if (key === active?.key) return;
    setActiveKey(key);
    setEditingKey(undefined);
    setEditError("");
    setEditNotice("");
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
    setEditingKey(undefined);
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
    setConditionsOpen(true);
    setEditingKey(undefined);
    resetPanels();
    requestAnimationFrame(() => conditionsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  function openSummaryEvidence() {
    if (!summaryField) return;
    setConditionsOpen(true);
    setFieldFilter("all");
    setActiveKey(summaryField.key);
    setEditingKey(undefined);
    setEditError("");
    setEditNotice("");
    resetPanels();
    requestAnimationFrame(() => conditionsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  async function loadChunks(side: EvidenceSide, query: string, requestedDocumentId?: number) {
    if (!active) return;
    const requestId = ++requests.current[side].chunks;
    const documentId = requestedDocumentId
      ?? panels[side].documentId
      ?? active[side].document_id
      ?? primaryDocumentIds[side];
    const search = new URLSearchParams();
    if (query.trim()) search.set("q", query.trim());
    if (documentId) search.set("document_id", String(documentId));
    const suffix = search.toString() ? `?${search.toString()}` : "";
    patchPanel(side, {
      documentId,
      chunksLoading: true,
      chunksError: "",
      chunks: [],
      selectionError: "",
    });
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
    if (!panel.editorOpen && !panel.chunks.length && !panel.chunksLoading && !panel.chunksError) {
      const documentId = panel.documentId ?? active[side].document_id ?? primaryDocumentIds[side];
      void loadChunks(side, panel.query, documentId);
    }
  }

  function changeChunkDocument(side: EvidenceSide, documentId: number) {
    patchPanel(side, { documentId, chunks: [] });
    void loadChunks(side, panels[side].query, documentId);
  }

  function localContext(side: EvidenceSide, chunk: ComparisonSourceChunk): ComparisonEvidenceContext & { pending?: boolean } {
    return {
      filename: chunk.filename || documentName(side, chunk.document_id),
      chunk_id: chunk.chunk_id,
      ordinal: chunk.ordinal,
      content: chunk.content,
      page_number: chunk.page_number ?? null,
      document_id: chunk.document_id ?? panels[side].documentId ?? primaryDocumentIds[side],
      section: chunk.section,
      table_label: chunk.table_label,
      figure_label: chunk.figure_label,
      location: chunk.location,
      scope: chunk.scope,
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
    const documentId = active[side].document_id ?? panel.documentId ?? primaryDocumentIds[side];
    patchPanel(side, { contextError: "" });
    const local = panel.chunks.find((chunk) => chunk.chunk_id === chunkId);
    if (local && chunkId !== savedField?.[side].chunk_id) {
      patchPanel(side, { context: localContext(side, local) });
      return;
    }
    const search = new URLSearchParams();
    if (documentId) search.set("document_id", String(documentId));
    const suffix = search.toString() ? `?${search.toString()}` : "";
    const requestId = ++requests.current[side].context;
    patchPanel(side, { contextLoading: true });
    try {
      const data = await api<ComparisonEvidenceContext>(
        `/research/comparisons/${comparison.id}/evidence/${side}/${active.key}${suffix}`,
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
    if (clean.length > 500) {
      patchPanel(side, { selectionError: `引用摘录最多 500 字，当前 ${clean.length} 字，请缩短选区。` });
      return;
    }
    patchPanel(side, { selectionError: "" });
    onEdit(active.key, {
      [side]: {
        ...active[side],
        document_id: chunk.document_id ?? panels[side].documentId ?? active[side].document_id,
        chunk_id: chunk.chunk_id,
        excerpt: clean,
      },
    });
  }

  function chooseChunk(side: EvidenceSide, chunk: ComparisonSourceChunk) {
    if (!active) return;
    const existing = active[side].excerpt;
    const keep = existing?.trim() && normalizeText(chunk.content).includes(normalizeText(existing)) ? existing : null;
    const documentId = chunk.document_id ?? panels[side].documentId ?? active[side].document_id ?? primaryDocumentIds[side];
    patchPanel(side, {
      selectionError: "",
      contextError: "",
      ...(panels[side].context ? { context: localContext(side, chunk) } : {}),
    });
    onEdit(active.key, {
      [side]: {
        ...active[side],
        document_id: documentId,
        chunk_id: chunk.chunk_id,
        excerpt: keep,
      },
    });
  }

  function captureSelection(side: EvidenceSide, container: HTMLElement) {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (!container.contains(range.commonAncestorContainer)) return;
    const text = selection.toString().trim();
    if (!text) return;
    if (text.length > 500) {
      patchPanel(side, { selectionError: `选中的文字有 ${text.length} 字，摘录最多 500 字。` });
      return;
    }
    applyExcerpt(side, text);
  }

  function clearReference(side: EvidenceSide) {
    if (!active) return;
    requests.current[side].context += 1;
    onEdit(active.key, { [side]: { ...active[side], document_id: null, excerpt: null, chunk_id: null } });
    patchPanel(side, { context: undefined, contextLoading: false, contextError: "", selectionError: "" });
  }

  function cancelEditing() {
    if (active) onDiscardField?.(active.key);
    setEditingKey(undefined);
    setEditError("");
    setEditNotice("");
    resetPanels();
  }

  async function saveEditing() {
    if (!active || editSaving || fieldSaving) return;
    setEditError("");
    setEditNotice("");
    if (!onSaveField) {
      setEditError("当前页面不支持单独保存修改。");
      return;
    }
    setEditSaving(true);
    try {
      const saved = await onSaveField(active);
      if (saved) {
        setEditingKey(undefined);
        setEditNotice("修改已保存，复核状态已回到待复核。");
        resetPanels();
      }
    } catch (reason) {
      setEditError(reason instanceof Error ? reason.message : "修改保存失败");
    } finally {
      setEditSaving(false);
    }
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
      if (nextKey) {
        setFieldFilter("all");
        setActiveKey(nextKey);
      } else {
        setActiveKey(submittedKey);
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function confirm() {
    if (!canConfirm) return;
    setSubmitting(true);
    try {
      await onConfirm();
    } finally {
      setSubmitting(false);
    }
  }

  function toggleMaterialSelection(side: EvidenceSide, documentId: number) {
    setMaterialSelection((previous) => ({
      ...previous,
      [side]: previous[side].includes(documentId)
        ? previous[side].filter((id) => id !== documentId)
        : [...previous[side], documentId],
    }));
  }

  async function attachSelected(side: EvidenceSide) {
    const ids = materialSelection[side];
    if (!ids.length || !onAttachMaterials || materialSaving) return;
    setMaterialSaving(side);
    setMaterialsError("");
    setMaterialsNotice("");
    try {
      await onAttachMaterials(side, ids);
      setMaterialSelection((previous) => ({ ...previous, [side]: [] }));
      setMaterialsNotice(`已补挂 ${ids.length} 份${side === "paper" ? "论文补充材料" : "运行补充文件"}。`);
    } catch (reason) {
      setMaterialsError(reason instanceof Error ? reason.message : "补挂资料失败");
    } finally {
      setMaterialSaving(undefined);
    }
  }

  async function uploadMaterials(side: EvidenceSide, files: FileList | null) {
    if (!files?.length || !onUploadMaterials || materialSaving) return;
    setMaterialSaving(side);
    setMaterialsError("");
    setMaterialsNotice("");
    try {
      await onUploadMaterials(side, Array.from(files));
      setMaterialsNotice(`已上传并补挂 ${files.length} 份${side === "paper" ? "论文补充材料" : "运行补充文件"}。`);
    } catch (reason) {
      setMaterialsError(reason instanceof Error ? reason.message : "上传补充资料失败");
    } finally {
      setMaterialSaving(undefined);
    }
  }

  async function previewMaterial(side: EvidenceSide, documentId: number) {
    if (materialPreview?.side === side && materialPreview.documentId === documentId && !materialPreview.loading) {
      setMaterialPreview(undefined);
      return;
    }
    setMaterialPreview({ side, documentId, loading: true, error: "", chunks: [] });
    try {
      const chunks = await api<ComparisonSourceChunk[]>(
        `/research/comparisons/${comparison.id}/source-chunks/${side}?document_id=${documentId}`,
      );
      setMaterialPreview({ side, documentId, loading: false, error: "", chunks });
    } catch (reason) {
      setMaterialPreview({
        side,
        documentId,
        loading: false,
        error: reason instanceof Error ? reason.message : "原文读取失败",
        chunks: [],
      });
    }
  }

  return <section aria-label="检查论文与实验结果" className="space-y-4">
    <div id="comparison-summary" className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-2xs sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <button type="button" onClick={onBack} disabled={busy || savingField !== undefined} className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 transition-colors hover:text-blue-700 disabled:opacity-40"><ArrowLeft className="size-3.5" />返回列表</button>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <h2 className="break-words text-xl font-semibold text-slate-900">核验 #{comparison.id} · {comparison.metric}</h2>
            {Number.isInteger(comparison.revision) && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium tabular-nums text-slate-600">第 {comparison.revision} 版</span>}
          </div>
          {targetEntries.length > 0 && <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-500">
            {targetEntries.map(([label, entry]) => <div key={label}><dt className="inline">{label}：</dt><dd className="inline font-medium text-slate-800">{entry}</dd></div>)}
          </dl>}
        </div>
        <span className={cn("shrink-0 rounded-full px-3 py-1.5 text-xs font-medium", final ? "bg-emerald-50 text-emerald-700 ring-1 ring-inset ring-emerald-200/80" : "bg-blue-50 text-blue-700 ring-1 ring-inset ring-blue-200/80")}>{final ? "已人工确认" : "等待人工复核"}</span>
      </div>

      <div className="mt-5 grid gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(280px,0.85fr)]">
        <div className={cn("rounded-2xl border p-4 text-sm leading-6 sm:p-5", verdict?.box ?? (legacyBlocked ? "border-amber-200 bg-amber-50/70 text-amber-950" : "border-blue-200 bg-blue-50/60 text-blue-950"))}>
          <div className="flex items-start gap-3">
            <VerdictIcon className={cn("mt-0.5 size-5 shrink-0", verdict?.iconColor ?? (legacyBlocked ? "text-amber-600" : "text-blue-600"))} />
            <div className="min-w-0 flex-1">
              <strong className="block text-base font-semibold">{verdict?.title ?? (legacyBlocked ? "实验条件存在差异或尚未核实" : "已找到的关键条件一致，仍需核对原文")}</strong>
              {primaryReason && <p className="mt-2 flex flex-wrap items-start gap-2 break-words text-xs leading-5 text-slate-800">
                <span className={cn(
                  "shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-semibold",
                  primaryReason.kind === "conflict" ? "bg-red-100 text-red-800"
                    : primaryReason.kind === "uncertain" ? "bg-sky-100 text-sky-800"
                      : "bg-amber-100 text-amber-800",
                )}>{primaryReason.kind === "conflict" ? "冲突" : primaryReason.kind === "uncertain" ? "疑点" : "缺项"}</span>
                <span className="min-w-0 flex-1">{primaryReason.message}</span>
              </p>}
              {!primaryReason && <p className="mt-1 text-xs leading-5 opacity-90">{legacyBlocked ? "实验条件有差异，或资料不够完整，暂时不能直接比较结果。" : "先核对结果对应的目标行、指标列和实验条件，再决定是否可直接比较。"}</p>}
              {reasons.length > 1 && <p className="mt-2 text-xs font-medium text-slate-600">另有 {reasons.length - 1} 项条件差异或待查点，可在“全部条件与证据”中查看。</p>}
              {comparability?.material_notice && <p className="mt-2 text-xs leading-5 text-slate-700">{comparability.material_notice} <button type="button" onClick={() => setMaterialsOpen(true)} className="font-medium text-blue-700 underline">查看资料</button></p>}
              {comparability?.numeric && (
                <div className="mt-3 rounded-xl bg-white/70 px-3 py-2 text-xs leading-5 text-slate-700">
                  <span>单位：<strong className="font-medium text-slate-900">{comparability.numeric.unit === "percent" ? "%" : comparability.numeric.unit || "待确认"}</strong></span>
                  {comparability.numeric.mode !== "none" && comparability.numeric.delta && <span className="ml-4">{comparability.numeric.mode === "direct" ? "直接差值" : "参考差值"}（运行 − 论文）：<strong className="tabular-nums text-slate-900">{comparability.numeric.delta}</strong> {comparability.numeric.delta_unit === "percentage_points" ? "百分点" : comparability.numeric.delta_unit || ""}</span>}
                  {comparability.numeric.note && <p className="mt-1 text-amber-800">{comparability.numeric.note}</p>}
                </div>
              )}
            </div>
          </div>
        </div>

        {valueField && <div className="rounded-2xl border border-slate-200/90 bg-slate-50/60 p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-700">{valueField.label}</span>
            <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", statusPillStyles[valueField.status])}>{comparisonLabels[valueField.status]}</span>
          </div>
          <div className="mt-3 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
            <div className="min-w-0 rounded-xl bg-white px-3 py-2.5">
              <span className="block text-[11px] font-medium text-slate-500">论文</span>
              <span className="mt-1 block break-words text-base font-semibold tabular-nums text-slate-900">{valueField.paper.value ?? "未提取"}</span>
            </div>
            <span className="text-xs font-semibold text-slate-400" aria-hidden="true">{valueField.status === "aligned" ? "=" : valueField.status === "mismatch" ? "≠" : "?"}</span>
            <div className={cn("min-w-0 rounded-xl px-3 py-2.5", valueField.status === "mismatch" ? "bg-amber-50" : "bg-white")}>
              <span className="block text-[11px] font-medium text-slate-500">本次运行</span>
              <span className="mt-1 block break-words text-base font-semibold tabular-nums text-slate-900">{valueField.run.value ?? "未提取"}</span>
            </div>
          </div>
        </div>}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {summaryField && <button type="button" onClick={openSummaryEvidence} className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-700">{comparisonLabels[summaryField.status] === "存在差异" ? `查看${summaryField.label}依据` : "查看核心依据"}<ChevronRight className="size-3.5" /></button>}
        <Link to={askHref ?? comparisonResearchHref(comparison.id)} className="inline-flex items-center gap-1.5 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-medium text-blue-700 transition-colors hover:bg-blue-100">追问<ChevronRight className="size-3.5" /></Link>
        {onReplaceRun && <button type="button" onClick={onReplaceRun} disabled={busy || savingField !== undefined} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-40">换一份运行记录</button>}
        <span className="ml-auto text-[11px] text-slate-500">默认只展示摘要；详细条件、图表、补充资料和人工复核按需展开。</span>
      </div>
    </div>

    {(extraConditions.length > 0 || comparability?.coverage) && <details open={extrasOpen}
      onToggle={(event) => setExtrasOpen(event.currentTarget.open)}
      className="rounded-2xl border border-slate-200/90 bg-white shadow-2xs">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-5 py-4 [&::-webkit-details-marker]:hidden sm:px-6">
        <span>
          <span className="block text-sm font-semibold text-slate-900">任务补充条件</span>
          <span className="mt-0.5 block text-xs text-slate-500">
            {extraConditions.length > 0 ? `${extraConditions.length} 项补充条件 · 未解决 ${unresolvedExtras.length} 项` : "查看通用字段之外的适用范围说明"}
            {comparability?.coverage?.complete === false ? " · 当前结论仅覆盖通用字段" : comparability?.coverage?.complete ? " · 覆盖完整" : ""}
          </span>
        </span>
        <ChevronDown className={cn("size-4 text-slate-400 transition-transform", extrasOpen && "rotate-180")} />
      </summary>
      <div className="border-t border-slate-100 p-4 sm:p-6">
        {comparability?.coverage?.message && <p className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 text-xs leading-5 text-amber-900">{comparability.coverage.message}</p>}
        {extraConditions.length > 0 && <div className="mt-3 grid gap-3 lg:grid-cols-2">
          {extraConditions.map((condition) => <article key={condition.key} className="rounded-2xl border border-slate-200/90 bg-slate-50/40 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">{condition.label}</h3>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", statusPillStyles[condition.status])}>{comparisonLabels[condition.status]}</span>
                <span className={cn("text-[11px] font-medium", reviewTextStyles[condition.review_status])}>{reviewLabels[condition.review_status]}</span>
              </div>
            </div>
            {condition.scope && <p className="mt-2 rounded-lg bg-white px-2.5 py-2 text-xs leading-5 text-slate-600"><strong className="font-semibold text-slate-800">适用范围：</strong>{condition.scope}</p>}
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              {(["paper", "run"] as const).map((side) => {
                const evidence = condition[side];
                return <div key={side} className="min-w-0 rounded-xl border border-slate-200/80 bg-white p-3">
                  <p className="text-[11px] font-semibold text-slate-500">{side === "paper" ? "论文报告" : "本次运行"}</p>
                  <p className="mt-1 break-words text-sm font-semibold text-slate-900">{evidence.value ?? "未找到"}</p>
                  <blockquote className="mt-2 break-words rounded-lg bg-slate-50 p-2.5 text-xs leading-5 text-slate-700">{evidence.excerpt ?? "未找到可核实的原文摘录。"}</blockquote>
                  <p className="mt-1.5 text-[11px] leading-5 text-slate-500">来源：{documentName(side, evidence.document_id)}{evidence.chunk_id !== null ? ` · 片段 #${evidence.chunk_id}` : ""}{locationText(evidence) ? ` · ${locationText(evidence)}` : ""}</p>
                </div>;
              })}
            </div>
            {condition.note && <p className="mt-3 text-xs leading-5 text-slate-600"><strong className="font-semibold text-slate-800">复核备注：</strong>{condition.note}</p>}
          </article>)}
        </div>}
      </div>
    </details>}

    <details open={conditionsOpen} onToggle={(event) => setConditionsOpen(event.currentTarget.open)} ref={conditionsRef}
      className="scroll-mt-20 rounded-2xl border border-slate-200/90 bg-white shadow-2xs">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-5 py-4 [&::-webkit-details-marker]:hidden sm:px-6">
        <span>
          <span className="block text-sm font-semibold text-slate-900">全部条件与证据</span>
          <span className="mt-0.5 block text-xs text-slate-500">{attentionCount} 项差异/待查 · 已核实 {confirmed}/{comparison.fields.length} · 未解决 {unresolvedFields.length}</span>
        </span>
        <ChevronDown className={cn("size-4 text-slate-400 transition-transform", conditionsOpen && "rotate-180")} />
      </summary>

      <div className="border-t border-slate-100 p-4 sm:p-6">
        {reviewError && <p role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm leading-5 text-red-700">{reviewError}</p>}
        {reviewNotice && <p role="status" className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm leading-5 text-emerald-800">{reviewNotice}</p>}
        {editError && <p role="alert" className="mb-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm leading-5 text-red-700">{editError}</p>}
        {editNotice && <p role="status" className="mb-4 rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm leading-5 text-blue-800">{editNotice}</p>}

        <div className="grid items-start gap-5 xl:grid-cols-[minmax(360px,0.9fr)_minmax(0,1.1fr)]">
          <div className="overflow-hidden rounded-2xl border border-slate-200/90 bg-white">
            <div className="border-b border-slate-100 px-4 py-4 sm:px-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">核对实验条件和结果</h3>
                  <p className="mt-1 text-xs text-slate-500">点击一项查看两侧原文；修改与确认均在详情中完成。</p>
                </div>
                <div role="group" aria-label="筛选核对内容" className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5">
                  <button type="button" aria-pressed={fieldFilter === "all"} onClick={() => changeFilter("all")} className={cn("rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors", fieldFilter === "all" ? "bg-white text-slate-900 shadow-2xs" : "text-slate-600")}>全部</button>
                  <button type="button" aria-pressed={fieldFilter === "attention"} onClick={() => changeFilter("attention")} className={cn("rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors", fieldFilter === "attention" ? "bg-white text-amber-800 shadow-2xs" : "text-slate-600")}>差异/待查{attentionCount > 0 && <span className="ml-1 tabular-nums text-slate-400">{attentionCount}</span>}</button>
                  <button type="button" aria-pressed={fieldFilter === "unresolved"} onClick={() => changeFilter("unresolved")} className={cn("rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors", fieldFilter === "unresolved" ? "bg-white text-amber-800 shadow-2xs" : "text-slate-600")}>未解决{unresolvedFields.length > 0 && <span className="ml-1 tabular-nums text-amber-600">{unresolvedFields.length}</span>}</button>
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
                    return <tr key={field.key} onClick={() => selectField(field.key)} className={cn("cursor-pointer transition-colors", isActive ? "bg-blue-50/85" : isMismatch ? "bg-amber-50/40 hover:bg-amber-50/65" : "hover:bg-slate-50/90")}>
                      <th scope="row" className={cn("px-4 py-3 text-left align-top font-medium", isActive ? "border-l-3 border-l-blue-600" : isMismatch ? "border-l-3 border-l-amber-500" : "border-l-3 border-l-transparent")}>
                        <button type="button" aria-pressed={isActive} onClick={(event) => { event.stopPropagation(); selectField(field.key); }} className="text-left text-xs font-semibold text-slate-900 hover:text-blue-700 sm:text-sm">{field.label}</button>
                        <span className={cn("mt-1 block text-[11px] font-medium", reviewTextStyles[field.review_status])}>{reviewLabels[field.review_status]}</span>
                      </th>
                      <td className="px-3 py-3 align-top">
                        <div className="space-y-1.5 text-xs leading-5">
                          <div className="flex items-baseline gap-2"><span className="w-7 shrink-0 text-[11px] font-medium text-slate-500">论文</span><span className="min-w-0 flex-1 break-words text-slate-900">{field.paper.value ?? "—"}</span></div>
                          <div className="flex items-baseline gap-2"><span className="w-7 shrink-0 text-[11px] font-medium text-slate-500">本地</span><span className={cn("min-w-0 flex-1 break-words", isMismatch ? "font-semibold text-amber-900" : "text-slate-900")}>{field.run.value ?? "—"}</span></div>
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right align-top"><span className={cn("inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium", statusPillStyles[field.status])}>{comparisonLabels[field.status]}</span></td>
                    </tr>;
                  })}
                  {visibleFields.length === 0 && <tr><td colSpan={3} className="px-4 py-10 text-center text-sm text-slate-500">当前筛选下没有需要处理的内容。</td></tr>}
                </tbody>
              </table>
            </div>
          </div>

          {active ? <div className="rounded-2xl border border-slate-200/90 bg-white p-4 sm:p-5" aria-label="当前内容的原文和确认">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-semibold text-slate-900">{active.label} · {editing ? "编辑依据" : "查看来源"}</h3>
                  <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium", statusPillStyles[active.status])}>{comparisonLabels[active.status]}</span>
                </div>
                <p className={cn("mt-1 text-xs font-medium", reviewTextStyles[active.review_status])}>复核状态：{reviewLabels[active.review_status]}</p>
              </div>
              {visibleFields.length > 1 && <div className="flex items-center gap-1">
                <button type="button" onClick={() => stepField(-1)} aria-label="上一项" className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50"><ChevronLeft className="size-4" /></button>
                <span className="px-1.5 text-xs tabular-nums text-slate-500">{activeIndex + 1}/{visibleFields.length}</span>
                <button type="button" onClick={() => stepField(1)} aria-label="下一项" className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50"><ChevronRight className="size-4" /></button>
              </div>}
            </div>

            <div className="mt-4 grid gap-4 md:grid-cols-2">
              {(["paper", "run"] as const).map((side) => {
                const evidence = active[side];
                const panel = panels[side];
                const dirty = !!savedField && (
                  evidence.excerpt !== savedField[side].excerpt
                  || evidence.chunk_id !== savedField[side].chunk_id
                  || (evidence.document_id ?? null) !== (savedField[side].document_id ?? null)
                );
                const chunk = panel.chunks.find((item) => item.chunk_id === evidence.chunk_id);
                const incomplete = evidenceIncomplete(evidence);
                return <div key={side} className="min-w-0 rounded-xl border border-slate-200/90 bg-slate-50/40 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-slate-800">{side === "paper" ? "论文中的记录" : "本地实验的记录"}</p>
                    {dirty && <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700">尚未保存</span>}
                  </div>

                  {editing ? <label className="mt-2 block text-xs font-medium text-slate-600">记录值
                    <input value={evidence.value ?? ""} onChange={(event) => onEdit(active.key, { [side]: { ...evidence, value: event.target.value || null } })} disabled={final || fieldSaving || editSaving} aria-label={`${active.label} · ${sideLabel(side)}记录值`} className="mt-1.5 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none focus:border-blue-400 disabled:bg-slate-100/70" placeholder="资料不足或尚未找到" />
                  </label> : <div className="mt-2 rounded-xl border border-slate-200/80 bg-white px-3 py-2.5">
                    <span className="block text-[11px] font-medium text-slate-500">记录值</span>
                    <span className="mt-0.5 block break-words text-sm font-semibold text-slate-900">{evidence.value ?? "未提取"}</span>
                  </div>}

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-slate-600">原文摘录</p>
                    <span className="text-[11px] text-slate-500">来源：{documentName(side, evidence.document_id)}</span>
                  </div>
                  <blockquote className={cn("mt-1.5 min-h-16 break-words rounded-xl p-3 text-xs leading-6", dirty ? "border border-blue-200 bg-blue-50/60 text-slate-900" : "border border-slate-200/70 bg-white text-slate-700")}>
                    {evidence.excerpt ?? (evidence.chunk_id !== null ? "已选择片段，尚未选取要引用的原文。" : "未找到可核实的原文摘录。")}
                  </blockquote>
                  {(evidence.scope || locationText(evidence)) && <p className="mt-1.5 text-[11px] leading-5 text-slate-500">{[evidence.scope, locationText(evidence)].filter(Boolean).join(" · ")}</p>}
                  {incomplete && <p role="alert" className="mt-2 rounded-xl bg-amber-50 p-2.5 text-xs leading-5 text-amber-800">已选择片段，请先选取要引用的原文，或清除引用。</p>}

                  <div className="mt-2.5 flex flex-wrap items-center gap-2">
                    {evidence.chunk_id !== null && <button type="button" disabled={panel.contextLoading} onClick={() => { void openContext(side); }} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:border-blue-300 hover:text-blue-700 disabled:opacity-50"><Search className="size-3.5" />{panel.context ? "收起原文" : panel.contextError ? "重试查看原文" : "查看原文"}</button>}
                    {!final && !editing && <button type="button" disabled={busy || fieldSaving} onClick={() => {
                      setEditingKey(active.key);
                      setEditError("");
                      setEditNotice("");
                    }} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:border-blue-300 disabled:opacity-40">修改引用的原文</button>}
                    {editing && <button type="button" disabled={fieldSaving || editSaving} onClick={() => toggleEditor(side)} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:border-blue-300 disabled:opacity-40">{panel.editorOpen ? "收起片段选择" : "选择原文片段"}</button>}
                  </div>

                  {(panel.context || panel.contextLoading || panel.contextError) && <div className="mt-3 rounded-xl border border-blue-200/80 bg-blue-50/40 p-3" aria-label={`${sideLabel(side)}原文上下文`}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-slate-800">{sideLabel(side)}原文上下文</p>
                      {panel.context && <button type="button" onClick={() => patchPanel(side, { context: undefined })} className="text-xs font-medium text-blue-700 hover:underline">收起</button>}
                    </div>
                    {panel.contextLoading && <p role="status" className="mt-2 flex items-center gap-2 text-xs text-slate-600"><LoaderCircle className="size-4 animate-spin text-blue-600" />正在读取原文片段…</p>}
                    {panel.contextError && <p role="alert" className="mt-2 rounded-lg bg-amber-50 p-2 text-xs leading-5 text-amber-800">无法打开原文：{panel.contextError}。已保存的历史摘录仍保留在记录中。</p>}
                    {panel.context && <>
                      <p className="mt-1.5 break-all text-xs leading-5 text-slate-600">{panel.context.filename}{panel.context.document_id ? ` · 资料 #${panel.context.document_id}` : ""}{panel.context.page_number ? ` · 第 ${panel.context.page_number} 页` : ""} · 第 {panel.context.ordinal + 1} 段</p>
                      {locationText(panel.context) && <p className="mt-1 text-[11px] text-slate-500">{locationText(panel.context)}</p>}
                      <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-slate-200/70 bg-white p-3 text-xs leading-6 text-slate-800">{highlightExcerpt(panel.context.content, active?.[side].excerpt ?? null)}</pre>
                      {(panel.context.pending || panel.context.filename.toLowerCase().endsWith(".pdf")) && <p className="mt-2 text-xs leading-5 text-slate-500">{panel.context.pending ? "新引用将在保存时核查。" : panel.context.page_number ? "页码由摘录与 PDF 文本匹配得到。" : "这段摘录未能唯一匹配到 PDF 页码。"}</p>}
                    </>}
                  </div>}

                  {editing && panel.editorOpen && <div className="mt-3 space-y-2.5 rounded-xl border border-blue-200/80 bg-white p-3">
                    {sideDocumentIds(side).length > 1 && <label className="block text-xs font-medium text-slate-600">在这份资料的哪个文件中查找
                      <select value={panel.documentId ?? evidence.document_id ?? primaryDocumentIds[side]} onChange={(event) => changeChunkDocument(side, Number(event.target.value))} disabled={fieldSaving || editSaving || panel.chunksLoading} className="mt-1.5 h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-700">
                        {sideDocumentIds(side).map((id) => <option key={id} value={id}>{documentName(side, id)}</option>)}
                      </select>
                    </label>}
                    <textarea value={evidence.excerpt ?? ""} rows={3} maxLength={500} onChange={(event) => onEdit(active.key, { [side]: { ...evidence, excerpt: event.target.value || null } })} disabled={fieldSaving || editSaving} className="w-full resize-y rounded-lg border border-slate-200 bg-white p-2.5 text-xs leading-5 text-slate-800 outline-none focus:border-blue-400 disabled:bg-slate-50" placeholder="从下方资料片段中选取或复制一段原文" />
                    <p className="text-xs leading-5 text-slate-500">请使用所选资料中确实存在的原文；更换文件或片段后需重新选取引用内容。</p>
                    <div className="flex flex-wrap gap-2">
                      <input value={panel.query} onChange={(event) => patchPanel(side, { query: event.target.value })} onKeyDown={(event) => { if (event.key === "Enter" && panel.query.trim().length >= 2) { event.preventDefault(); void loadChunks(side, panel.query, panel.documentId); } }} disabled={panel.chunksLoading || fieldSaving || editSaving} maxLength={120} aria-label={`搜索${sideLabel(side)}文本片段`} placeholder="搜索这份资料，例如 ImageNet-1K" className="min-w-36 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs outline-none focus:border-blue-400 disabled:bg-slate-50" />
                      <button type="button" disabled={panel.query.trim().length < 2 || panel.chunksLoading || fieldSaving} onClick={() => void loadChunks(side, panel.query, panel.documentId)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40">搜索</button>
                      <button type="button" disabled={panel.chunksLoading || fieldSaving} onClick={() => { patchPanel(side, { query: "" }); void loadChunks(side, "", panel.documentId); }} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40">浏览片段</button>
                      {(evidence.excerpt || evidence.chunk_id !== null) && <button type="button" disabled={fieldSaving || editSaving} onClick={() => clearReference(side)} className="rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40">清除引用</button>}
                    </div>
                    {panel.chunksLoading && <p role="status" className="text-xs text-slate-500">正在查找所选来源…</p>}
                    {panel.chunksError && <p role="alert" className="rounded-lg bg-amber-50 p-2 text-xs text-amber-800">{panel.chunksError}</p>}
                    {!panel.chunksLoading && !panel.chunksError && panel.chunks.length === 0 && <p className="text-xs text-slate-500">没有匹配的文本片段。</p>}
                    <div className="max-h-64 space-y-2 overflow-y-auto">
                      {panel.chunks.map((item) => <details key={item.chunk_id} className="rounded-lg border border-slate-200 bg-slate-50/50 p-2">
                        <summary className="cursor-pointer text-xs font-medium text-slate-700">{item.filename || documentName(side, item.document_id)} · 第 {item.ordinal + 1} 段{locationText(item) ? ` · ${locationText(item)}` : ""}</summary>
                        <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-white p-2 text-xs leading-5 text-slate-700">{item.content}</pre>
                        <button type="button" disabled={fieldSaving || editSaving} onClick={() => chooseChunk(side, item)} className="mt-2 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40">选择此片段</button>
                      </details>)}
                    </div>
                    {chunk && <div className="rounded-lg border border-blue-200 bg-blue-50/30 p-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-slate-700">已选片段 · 第 {chunk.ordinal + 1} 段</p>
                        <button type="button" disabled={fieldSaving || editSaving || chunk.content.trim().length > 500} onClick={() => {
                          const text = chunk.content.trim();
                          if (text.length > 500) patchPanel(side, { selectionError: `该片段有 ${text.length} 字，超过 500 字上限，请划选引用文字。` });
                          else applyExcerpt(side, text);
                        }} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40">引用整段</button>
                      </div>
                      <pre tabIndex={0} onMouseUp={(event) => captureSelection(side, event.currentTarget)} onKeyUp={(event) => captureSelection(side, event.currentTarget)} onTouchEnd={(event) => captureSelection(side, event.currentTarget)} className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-white p-2 text-xs leading-5 text-slate-700">{highlightExcerpt(chunk.content, evidence.excerpt)}</pre>
                      <p className="mt-2 text-xs leading-5 text-slate-500">在片段中划选文字即可更新待保存摘录。</p>
                      {panel.selectionError && <p role="alert" className="mt-2 rounded-lg bg-amber-50 p-2 text-xs leading-5 text-amber-800">{panel.selectionError}</p>}
                    </div>}
                  </div>}
                </div>;
              })}
            </div>

            {editing ? <div className="mt-4 border-t border-slate-100 pt-4">
              <label className="block text-xs font-semibold text-slate-700">编辑说明 / 复核备注（可选）
                <textarea value={active.note} rows={2} maxLength={1000} onChange={(event) => onEdit(active.key, { note: event.target.value })} disabled={final || fieldSaving || editSaving} placeholder="例如：论文使用测试集，本地使用验证集，暂时不能直接比较。" className="mt-1.5 w-full resize-y rounded-xl border border-slate-200 p-3 text-sm font-normal text-slate-900 outline-none focus:border-blue-400 disabled:bg-slate-50" />
              </label>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button type="button" disabled={busy || fieldSaving || editSaving || hasIncompleteEvidence} onClick={() => void saveEditing()} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-xs hover:bg-blue-700 disabled:opacity-40">{editSaving || fieldSaving ? <LoaderCircle className="size-4 animate-spin" /> : <Check className="size-4" />}保存修改</button>
                <button type="button" disabled={fieldSaving || editSaving} onClick={cancelEditing} className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-40">取消</button>
                {hasIncompleteEvidence && <span role="alert" className="text-xs text-amber-700">请同时选择原文摘录和片段，或清除引用。</span>}
              </div>
            </div> : <div className="mt-4 border-t border-slate-100 pt-4">
              {active.note && <div className="mb-3 rounded-xl bg-slate-50 px-3 py-2.5 text-xs leading-5 text-slate-700"><strong className="text-slate-800">人工复核备注：</strong>{active.note}</div>}
              {!final && <div className="flex flex-wrap items-center gap-2">
                <button type="button" disabled={busy || savingField !== undefined || submitting || hasIncompleteEvidence || hasUnsavedChanges} onClick={() => void review("confirmed")} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-xs hover:bg-blue-700 disabled:opacity-40"><Check className="size-4" />确认并继续</button>
                <button type="button" disabled={busy || savingField !== undefined || submitting || hasIncompleteEvidence || hasUnsavedChanges} onClick={() => void review("unresolved")} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"><HelpCircle className="size-4 text-amber-600" />标记未解决</button>
                {hasUnsavedChanges && <span className="text-xs text-amber-700">请先保存修改，再确认此项。</span>}
              </div>}
              {final && <p className="inline-flex items-center gap-2 text-xs font-medium text-emerald-700"><CheckCircle2 className="size-4" />此记录已确认，内容只能查看。</p>}
            </div>}
          </div> : <div className="rounded-2xl border border-slate-200/90 bg-white p-8 text-center text-sm text-slate-500">当前筛选下没有待处理内容。</div>}
        </div>
      </div>
    </details>

    <details open={chartOpen} onToggle={(event) => setChartOpen(event.currentTarget.open)}
      className="rounded-2xl border border-slate-200/90 bg-white shadow-2xs">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-5 py-4 [&::-webkit-details-marker]:hidden sm:px-6">
        <span>
          <span className="block text-sm font-semibold text-slate-900">图表对照</span>
          <span className="mt-0.5 block text-xs text-slate-500">{chart?.view?.points.length ? `已有 ${chart.view.points.length} 个配对数` : chart?.series ? "已有结构化数据" : chart?.images?.paper || chart?.images?.run ? "已有原图资料" : "查看已有图表或添加图表"}</span>
        </span>
        <ChevronDown className={cn("size-4 text-slate-400 transition-transform", chartOpen && "rotate-180")} />
      </summary>
      <div className="border-t border-slate-100 p-3 sm:p-5">
        <ComparisonCharts comparison={comparison} documents={documents} chart={chart}
          onChange={onChartChange} onSave={onChartSave} saving={chartSaving} dirty={chartDirty}
          error={chartError} notice={chartNotice} final={final} />
      </div>
    </details>

    <details open={materialsOpen} onToggle={(event) => setMaterialsOpen(event.currentTarget.open)}
      className="rounded-2xl border border-slate-200/90 bg-white shadow-2xs">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-5 py-4 [&::-webkit-details-marker]:hidden sm:px-6">
        <span>
          <span className="block text-sm font-semibold text-slate-900">本次使用的资料</span>
          <span className="mt-0.5 block text-xs text-slate-500">论文 {sideDocumentIds("paper").length} 份 · 运行 {sideDocumentIds("run").length} 份 · 可补挂附录、配置、日志或补充结果</span>
        </span>
        <ChevronDown className={cn("size-4 text-slate-400 transition-transform", materialsOpen && "rotate-180")} />
      </summary>
      <div className="border-t border-slate-100 p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-slate-200/80 bg-slate-50 px-2.5 py-1.5 font-medium text-slate-800"><FileText className="size-3.5 shrink-0 text-blue-600" /><span className="truncate">{comparison.paper_name}</span></span>
            <span className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-slate-200/80 bg-slate-50 px-2.5 py-1.5 font-medium text-slate-800"><FileText className="size-3.5 shrink-0 text-emerald-600" /><span className="truncate">{comparison.run_name}</span></span>
          </div>
          <Link to="/sources" className="text-xs font-medium text-blue-700 hover:underline">管理资料库</Link>
        </div>

        {materialsError && <p role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">{materialsError}</p>}
        {materialsNotice && <p role="status" className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">{materialsNotice}</p>}

        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          {(["paper", "run"] as const).map((side) => {
            const documentIds = sideDocumentIds(side);
            const candidates = sideSelectableDocuments(side);
            return <div key={side} className="rounded-2xl border border-slate-200/90 bg-slate-50/40 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-semibold text-slate-900">{side === "paper" ? "论文、附录与补充材料" : "运行主记录与补充文件"}</h4>
                <span className="text-xs tabular-nums text-slate-500">{documentIds.length} 份</span>
              </div>
              <div className="mt-3 space-y-2">
                {documentIds.map((id) => <div key={id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium text-slate-800">{documentName(side, id)}</p>
                    <p className="mt-0.5 text-[11px] text-slate-500">{id === primaryDocumentIds[side] ? "主文件" : "补充资料"} · 资料 #{id}</p>
                  </div>
                  <button type="button" onClick={() => void previewMaterial(side, id)} className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-blue-700 hover:border-blue-300">查看原文</button>
                </div>)}
              </div>

              {!final && (onAttachMaterials || onUploadMaterials) && <div className="mt-3 rounded-xl border border-slate-200 bg-white p-3">
                {onAttachMaterials && <div>
                  <p className="text-xs font-semibold text-slate-700">从资料库补挂</p>
                  {candidates.length > 0 ? <div className="mt-2 max-h-28 space-y-1 overflow-y-auto">
                    {candidates.map((document) => <label key={document.id} className="flex cursor-pointer items-center gap-2 rounded-lg px-1.5 py-1 text-xs text-slate-700 hover:bg-slate-50">
                      <input type="checkbox" checked={materialSelection[side].includes(document.id)} onChange={() => toggleMaterialSelection(side, document.id)} className="size-3.5 accent-blue-600" />
                      <span className="truncate">{document.filename}</span>
                    </label>)}
                  </div> : <p className="mt-1 text-xs text-slate-500">资料库中没有未关联的可用文件。</p>}
                  <button type="button" disabled={!materialSelection[side].length || materialSaving !== undefined} onClick={() => void attachSelected(side)} className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-40"><FilePlus2 className="size-3.5" />{materialSaving === side ? "正在挂载…" : `挂到${side === "paper" ? "论文" : "运行"}侧`}</button>
                </div>}
                {onUploadMaterials && <label className="mt-3 inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-blue-700 hover:underline">
                  <Upload className="size-3.5" />上传并补挂文件
                  <input type="file" multiple disabled={materialSaving !== undefined} onChange={(event) => {
                    const input = event.currentTarget;
                    void uploadMaterials(side, input.files).finally(() => { input.value = ""; });
                  }} className="sr-only" aria-label={`上传${side === "paper" ? "论文" : "运行"}补充文件`} />
                </label>}
              </div>}
            </div>;
          })}
        </div>

        {materialPreview && <div className="mt-4 rounded-2xl border border-blue-200 bg-blue-50/30 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-semibold text-slate-900">{documentName(materialPreview.side, materialPreview.documentId)}</p>
              <p className="mt-0.5 text-xs text-slate-500">{materialPreview.side === "paper" ? "论文侧" : "运行侧"} · 资料 #{materialPreview.documentId}</p>
            </div>
            <button type="button" onClick={() => setMaterialPreview(undefined)} className="text-xs font-medium text-blue-700 hover:underline">收起</button>
          </div>
          {materialPreview.loading && <p role="status" className="mt-3 flex items-center gap-2 text-xs text-slate-600"><LoaderCircle className="size-4 animate-spin text-blue-600" />正在读取原文片段…</p>}
          {materialPreview.error && <p role="alert" className="mt-3 rounded-lg bg-amber-50 p-2.5 text-xs text-amber-800">{materialPreview.error}</p>}
          {!materialPreview.loading && !materialPreview.error && !materialPreview.chunks.length && <p className="mt-3 text-xs text-slate-500">这份资料没有可显示的文本片段。</p>}
          {materialPreview.chunks.length > 0 && <div className="mt-3 max-h-80 space-y-2 overflow-y-auto">
            {materialPreview.chunks.slice(0, 40).map((chunk) => <details key={chunk.chunk_id} className="rounded-xl border border-slate-200 bg-white p-3">
              <summary className="cursor-pointer text-xs font-medium text-slate-700">片段 #{chunk.chunk_id} · 第 {chunk.ordinal + 1} 段{locationText(chunk) ? ` · ${locationText(chunk)}` : ""}</summary>
              <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-2.5 text-xs leading-5 text-slate-700">{chunk.content}</pre>
            </details>)}
          </div>}
        </div>}
      </div>
    </details>

    <details open={reviewOpen} onToggle={(event) => setReviewOpen(event.currentTarget.open)}
      className="rounded-2xl border border-slate-200/90 bg-white shadow-2xs">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-5 py-4 [&::-webkit-details-marker]:hidden sm:px-6">
        <span>
          <span className="block text-sm font-semibold text-slate-900">人工复核与归档</span>
          <span className="mt-0.5 block text-xs text-slate-500">已处理 {processed}/{comparison.fields.length} 项 · 未解决 {unresolvedFields.length} 项 · {final ? "已归档只读" : "全部项处理后归档"}</span>
        </span>
        <ChevronDown className={cn("size-4 text-slate-400 transition-transform", reviewOpen && "rotate-180")} />
      </summary>
      <div className="border-t border-slate-100 p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-600" aria-label="复核进度">
              <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-emerald-500" aria-hidden="true" />已核实 <strong className="tabular-nums text-slate-900">{confirmed}</strong></span>
              <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-amber-500" aria-hidden="true" />未解决 <strong className="tabular-nums text-amber-700">{unresolvedFields.length}</strong></span>
              <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-blue-500" aria-hidden="true" />待复核 <strong className="tabular-nums text-blue-700">{pending}</strong></span>
              <span className="tabular-nums text-slate-500">共 {comparison.fields.length} 项</span>
            </div>
            <div className="mt-2.5 flex h-2 w-full max-w-xl overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
              {confirmed > 0 && <div className="bg-emerald-500" style={{ width: `${(confirmed / totalFields) * 100}%` }} />}
              {unresolvedFields.length > 0 && <div className="bg-amber-400" style={{ width: `${(unresolvedFields.length / totalFields) * 100}%` }} />}
              {pending > 0 && <div className="bg-blue-500/25" style={{ width: `${(pending / totalFields) * 100}%` }} />}
            </div>
          </div>
          {!final && <button type="button" disabled={!canConfirm} onClick={() => { void confirm(); }} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-medium text-white shadow-xs hover:bg-blue-700 disabled:opacity-40"><CheckCircle2 className="size-4" />确认并保存摘要</button>}
        </div>

        {unresolvedFields.length > 0 && <div className="mt-4 rounded-xl border border-amber-200/80 bg-amber-50/70 p-3.5">
          <p className="text-xs font-semibold text-amber-950">{final ? "已保留的未解决问题" : "归档前仍需保留的未解决问题"}</p>
          <ul className="mt-2 space-y-1.5 text-xs leading-5 text-amber-900">
            {unresolvedFields.map((field) => {
              const reason = comparability?.reasons.find((item) => matchesField(field, item.field));
              return <li key={field.key}><strong>{field.label}</strong>：{field.note.trim() || reason?.message || `${comparisonLabels[field.status]}（论文：${field.paper.value ?? "—"}；本地：${field.run.value ?? "—"}）`}</li>;
            })}
          </ul>
        </div>}

        <p className="mt-4 text-xs leading-5 text-slate-500">{final ? "记录已归档，摘要、原始证据、图表和未解决项仍可查看。" : pending > 0 ? `还有 ${pending} 项内容待确认。可展开“全部条件与证据”逐项查看并确认。` : hasUnsavedChanges ? "还有尚未保存的修改，保存后再归档。" : unresolvedFields.length > 0 ? `所有内容均已检查，仍有 ${unresolvedFields.length} 项未解决。` : "所有内容均已检查，可以确认并保存摘要。"}</p>
      </div>
    </details>
  </section>;
}

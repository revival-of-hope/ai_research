import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  Image as ImageIcon,
  LoaderCircle,
  Save,
  Table2,
  Trash2,
  Upload,
} from "lucide-react";

import { api } from "@/lib/api";
import { comparisonDocumentIds } from "@/lib/comparison";
import type {
  ChartCrop,
  ChartCsvResult,
  ChartCsvRow,
  ChartDataRow,
  ChartImages,
  ChartPaperRow,
  ChartPaperImage,
  ChartPaperRows,
  ChartPoint,
  ChartRunImageUpload,
  ChartRunImage,
  ChartSeries,
  ChartView,
  Comparison,
  ComparisonChart,
  ComparisonSourceChunk,
} from "@/lib/comparison";
import type { SourceDocument } from "@/lib/types";
import { cn } from "@/lib/utils";

type Props = {
  comparison: Comparison;
  chart?: ComparisonChart | null;
  onChange: (chart: ComparisonChart) => void;
  onSave: () => Promise<Comparison | null> | void;
  saving?: boolean;
  dirty?: boolean;
  error?: string;
  notice?: string;
  final: boolean;
  documents?: SourceDocument[];
};

type Tab = "images" | "series";

function cloneChart(chart: ComparisonChart): ComparisonChart {
  return JSON.parse(JSON.stringify(chart)) as ComparisonChart;
}

function emptySeries(comparison: Comparison): ChartSeries {
  return {
    paper: {
      metric: comparison.metric,
      unit: "%",
      x_axis: "model",
      x_source: "论文目标表",
      rows: [],
    },
    run: {
      metric: comparison.metric,
      unit: "%",
      x_axis: "model",
      x_source: "CSV",
      rows: [],
    },
    axis_mode: "model",
    axis_confirmed: false,
    unit_confirmed: false,
    borrow_paper_macs: false,
    notes: "",
  };
}

function emptyChart(comparison: Comparison): ComparisonChart {
  return {
    images: {
      paper: { figure_label: "", note: "" },
      run: { filename: "", stored_name: "", note: "" },
    },
    series: emptySeries(comparison),
  };
}

function parseNumberCell(raw: string): number | null {
  const text = raw.trim().replaceAll(",", "").replace(/%$/, "");
  if (!text) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

function normalizedKey(value: string) {
  return value.normalize("NFKC").toLowerCase().replace(/\s*\/\s*/g, "/").replace(/\s*-\s*/g, "-").trim();
}

function chunkLocation(chunk: ComparisonSourceChunk) {
  return [
    chunk.page_number ? `第 ${chunk.page_number} 页` : "",
    chunk.section || "",
    chunk.table_label || "",
    chunk.figure_label || "",
    ...Object.values(chunk.location ?? {}).filter((value) => typeof value === "string" && value.trim()),
  ].filter(Boolean).join(" · ");
}

function seriesRowsError(rows: ChartDataRow[]) {
  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const row of rows) {
    const key = normalizedKey(row.model);
    if (!key) return "配对键不能为空";
    if (seen.has(key) && !duplicates.includes(row.model)) duplicates.push(row.model);
    seen.add(key);
  }
  return duplicates.length ? `配对键重复，请先消歧：${duplicates.join("、")}` : "";
}

function clamp(value: number) {
  return Math.max(0, Math.min(1, value));
}

function ChartPlot({
  view,
  series,
  selected,
  onSelect,
}: {
  view: ChartView;
  series: ChartSeries;
  selected?: string;
  onSelect: (model: string) => void;
}) {
  const points = view.points;
  const numericAxis = view.x_axis === "macs_g";
  const ordered = numericAxis
    ? [...points].sort((left, right) => (left.paper_x ?? left.run_x ?? 0) - (right.paper_x ?? right.run_x ?? 0))
    : points;
  const yValues = points.flatMap((point) => [point.paper_value, point.run_value])
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  const xValues = points.flatMap((point) => [point.paper_x, point.run_x])
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  const maxY = yValues.length ? Math.max(...yValues) : 0;
  const minY = yValues.length ? Math.min(...yValues) : 0;
  const yMin = Math.min(0, minY);
  const yMax = view.unit === "percent"
    ? Math.max(100, maxY * 1.05)
    : Math.max(yMin + 1, maxY * 1.1);
  const xMin = numericAxis && xValues.length ? Math.min(...xValues) : 0;
  const xMax = numericAxis && xValues.length ? Math.max(...xValues) : Math.max(1, points.length - 1);
  const width = 680;
  const height = 310;
  const margin = { left: 54, right: 18, top: 18, bottom: 52 };
  const plotW = width - margin.left - margin.right;
  const plotH = height - margin.top - margin.bottom;
  const sx = (value: number) => margin.left + ((value - xMin) / (xMax - xMin || 1)) * plotW;
  const sy = (value: number) => margin.top + plotH - ((value - yMin) / (yMax - yMin || 1)) * plotH;
  const indexByModel = new Map(ordered.map((point, index) => [point.model, index]));

  function pointX(point: ChartPoint, side: "paper" | "run") {
    if (numericAxis) {
      const value = side === "paper" ? point.paper_x : point.run_x;
      return typeof value === "number" && Number.isFinite(value) ? value : null;
    }
    return indexByModel.get(point.model) ?? null;
  }

  function pointY(point: ChartPoint, side: "paper" | "run") {
    const value = side === "paper" ? point.paper_value : point.run_value;
    return typeof value === "number" && Number.isFinite(value) ? value : null;
  }

  function segments(side: "paper" | "run") {
    const groups: Array<Array<[number, number]>> = [];
    let current: Array<[number, number]> = [];
    for (const point of ordered) {
      const x = pointX(point, side);
      const y = pointY(point, side);
      if (x === null || y === null) {
        if (current.length) groups.push(current);
        current = [];
      } else {
        current.push([sx(x), sy(y)]);
      }
    }
    if (current.length) groups.push(current);
    return groups;
  }

  const yTicks = [0, 1, 2, 3, 4].map((step) => yMin + ((yMax - yMin) * step) / 4);
  const selectedPoint = points.find((point) => point.model === selected);
  const categoryLabels = ordered.map((point, index) => ({ index, label: point.model }));
  const numericLabels = [xMin, (xMin + xMax) / 2, xMax]
    .filter((value, index, all) => all.indexOf(value) === index);

  return <div className="space-y-4">
    {!view.overlay_allowed && <div role="status" className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50/80 px-3 py-2.5 text-xs leading-5 text-amber-950">
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
      <span>{view.block_reason || "当前条件不允许自动叠加比较，已保留原始数据表。"}</span>
    </div>}

    {view.overlay_allowed && points.length > 0 && <div className="overflow-x-auto rounded-2xl border border-slate-200/90 bg-white p-3">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="论文与运行结果对照图" className="min-w-[620px] w-full">
        <line x1={margin.left} y1={margin.top + plotH} x2={width - margin.right} y2={margin.top + plotH} stroke="#cbd5e1" />
        <line x1={margin.left} y1={margin.top} x2={margin.left} y2={margin.top + plotH} stroke="#cbd5e1" />
        {yTicks.map((tick, index) => <g key={index}>
          <line x1={margin.left} y1={sy(tick)} x2={width - margin.right} y2={sy(tick)} stroke="#e2e8f0" strokeDasharray="3 4" />
          <text x={margin.left - 8} y={sy(tick) + 4} textAnchor="end" fontSize="10" fill="#64748b">{tick.toFixed(view.unit === "percent" ? 0 : 2)}</text>
        </g>)}
        {!numericAxis && categoryLabels.map((item) => {
          const x = sx(item.index);
          const label = item.label.length > 14 ? `${item.label.slice(0, 13)}…` : item.label;
          return <text key={item.label} x={x} y={height - 25} textAnchor="middle" fontSize="10" fill="#64748b">{label}</text>;
        })}
        {numericAxis && numericLabels.map((value) => <text key={value} x={sx(value)} y={height - 25} textAnchor="middle" fontSize="10" fill="#64748b">{value.toFixed(1)}</text>)}
        {(["paper", "run"] as const).map((side) => segments(side).map((segment, index) => (
          <polyline
            key={`${side}-${index}`}
            fill="none"
            stroke={side === "paper" ? "#2563eb" : "#ea580c"}
            strokeWidth="2"
            strokeLinejoin="round"
            strokeLinecap="round"
            points={segment.map(([x, y]) => `${x},${y}`).join(" ")}
          />
        )))}
        {ordered.map((point) => <g key={point.model}>
          {(["paper", "run"] as const).map((side) => {
            const x = pointX(point, side);
            const y = pointY(point, side);
            if (x === null || y === null) return null;
            return <circle
              key={side}
              cx={sx(x)}
              cy={sy(y)}
              r={point.model === selected ? 6 : 4.5}
              fill={side === "paper" ? "#2563eb" : "#ea580c"}
              stroke="#fff"
              strokeWidth="1.5"
              className="cursor-pointer"
              onClick={() => onSelect(point.model)}
            >
              <title>{`${point.model} · ${side === "paper" ? "论文" : "运行"} ${side === "paper" ? point.paper_raw : point.run_raw}`}</title>
            </circle>;
          })}
        </g>)}
      </svg>
      <div className="mt-2 flex flex-wrap items-center gap-4 px-2 text-xs text-slate-600">
        <span className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-full bg-blue-600" />论文</span>
        <span className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-full bg-orange-600" />运行</span>
        <span>纵轴：{series.paper.metric || view.metric || "指标"}{view.unit === "percent" ? "（%）" : view.unit ? `（${view.unit}）` : ""}</span>
        <span>横轴：{numericAxis ? "MACs（G）" : "模型名（论文顺序）"}</span>
      </div>
    </div>}

    <div className="overflow-x-auto rounded-2xl border border-slate-200/90">
      <table className="w-full border-collapse text-left text-xs">
        <thead className="bg-slate-50 text-slate-500">
          <tr>
            <th className="px-3 py-2 font-medium">模型</th>
            <th className="px-3 py-2 font-medium">论文</th>
            <th className="px-3 py-2 font-medium">运行 / CSV</th>
            {view.delta_mode !== "none" && <th className="px-3 py-2 font-medium">{view.delta_mode === "direct" ? "直接差值" : "参考差值"}</th>}
            <th className="px-3 py-2 font-medium">来源</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {points.map((point) => <tr
            key={point.model}
            onClick={() => onSelect(point.model)}
            className={cn("cursor-pointer hover:bg-blue-50/50", point.model === selected && "bg-blue-50/70")}
          >
            <td className="px-3 py-2 font-medium text-slate-800">{point.model}</td>
            <td className="px-3 py-2 tabular-nums text-slate-700">{point.paper_raw || (point.paper_value ?? "—")}</td>
            <td className="px-3 py-2 tabular-nums text-slate-700">{point.missing_run ? "未配对" : point.run_raw || (point.run_value ?? "—")}</td>
            {view.delta_mode !== "none" && <td className="px-3 py-2 tabular-nums font-medium text-slate-800">{point.delta_text || "—"}</td>}
            <td className="px-3 py-2 text-slate-500">{point.run_x_source || "按模型名配对"}</td>
          </tr>)}
        </tbody>
      </table>
    </div>

    {view.delta_mode === "none" && view.overlay_allowed && <p className="text-xs leading-5 text-amber-800">实验条件尚未全部核实，当前只并列展示原值，不显示直接差值。</p>}
    {view.rounding_note && <p className="text-xs leading-5 text-amber-800">{view.rounding_note}</p>}
    {view.unmatched_run.length > 0 && <p className="text-xs leading-5 text-amber-800">CSV 中有未配对型号：{view.unmatched_run.join("、")}。</p>}

    {selectedPoint && <div className="rounded-2xl border border-slate-200/90 bg-slate-50/70 p-4 text-xs leading-5 text-slate-700">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="text-sm text-slate-900">{selectedPoint.model} · 数据点来源</strong>
        <span className="text-slate-500">点击图中其他点可切换</span>
      </div>
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <div className="rounded-xl bg-white p-3">
          <p className="font-semibold text-slate-800">论文原文</p>
          <p className="mt-1 text-slate-500">片段 #{selectedPoint.paper_chunk_id ?? "—"}{selectedPoint.paper_document_id ? ` · 资料 #${selectedPoint.paper_document_id}` : ""}</p>
          <p className="mt-1 break-words">{selectedPoint.paper_excerpt || "未保存论文摘录。"}</p>
        </div>
        <div className="rounded-xl bg-white p-3">
          <p className="font-semibold text-slate-800">CSV 原始行</p>
          <p className="mt-1 text-slate-500">第 {selectedPoint.run_source_line ?? "—"} 行</p>
          <pre className="mt-1 whitespace-pre-wrap break-words font-sans">{selectedPoint.run_raw_row ? JSON.stringify(selectedPoint.run_raw_row, null, 2) : "未配对或没有原始行。"}</pre>
          {selectedPoint.run_x_source && <p className="mt-1 text-slate-500">横坐标来源：{selectedPoint.run_x_source}</p>}
        </div>
      </div>
    </div>}
  </div>;
}

export function ComparisonCharts({
  comparison, chart, onChange, onSave, saving = false, dirty = false, error = "", notice = "", final,
  documents = [],
}: Props) {
  const currentChart = chart ?? emptyChart(comparison);
  const images: ChartImages = currentChart.images ?? {};
  const paperImage: ChartPaperImage = images.paper ?? {};
  const runImage: ChartRunImage = images.run ?? {};
  const series = currentChart.series ?? emptySeries(comparison);
  const [tab, setTab] = useState<Tab>(currentChart.series ? "series" : "images");
  const [paperZoom, setPaperZoom] = useState(100);
  const [runZoom, setRunZoom] = useState(100);
  const [paperNatural, setPaperNatural] = useState<{ width: number; height: number }>();
  const [paperError, setPaperError] = useState("");
  const [runError, setRunError] = useState("");
  const [pageInput, setPageInput] = useState(String(paperImage.page_number ?? ""));
  const [dragStart, setDragStart] = useState<{ x: number; y: number }>();
  const [dragRect, setDragRect] = useState<ChartCrop>();
  const [autoRows, setAutoRows] = useState<ChartPaperRow[]>([]);
  const [autoWarning, setAutoWarning] = useState("");
  const [autoLoading, setAutoLoading] = useState(false);
  const [paperFilter, setPaperFilter] = useState("");
  const [paperErrorLocal, setPaperErrorLocal] = useState("");
  const [manualPaper, setManualPaper] = useState({ model: "", x: "", value: "", unit: "%", source: "" });
  const [sourcePicker, setSourcePicker] = useState<number>();
  const [sourceChunks, setSourceChunks] = useState<ComparisonSourceChunk[]>([]);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [csvFilename, setCsvFilename] = useState("");
  const [csvColumns, setCsvColumns] = useState<string[]>([]);
  const [csvRows, setCsvRows] = useState<ChartCsvRow[]>([]);
  const [csvError, setCsvError] = useState("");
  const [pairingColumn, setPairingColumn] = useState("model");
  const [valueColumn, setValueColumn] = useState("top1_pct");
  const [xColumn, setXColumn] = useState("");
  const [runUnit, setRunUnit] = useState(series.run.unit || "%");
  const [selectedPoint, setSelectedPoint] = useState<string>();
  const fileInput = useRef<HTMLInputElement>(null);
  const paperDocumentIds = comparisonDocumentIds(comparison, "paper");
  const selectedPaperDocumentId = paperImage.document_id ?? comparison.paper_document_id;
  const paperDocuments = paperDocumentIds.map((id) => ({
    id,
    filename: documents.find((document) => document.id === id)?.filename
      ?? (id === comparison.paper_document_id ? comparison.paper_name : `资料 #${id}`),
  }));

  useEffect(() => {
    setTab(chart?.series ? "series" : "images");
    setPaperZoom(100);
    setRunZoom(100);
    setPaperNatural(undefined);
    setPaperError("");
    setRunError("");
    setPageInput(String(chart?.images?.paper?.page_number ?? ""));
    setDragStart(undefined);
    setDragRect(undefined);
    setAutoRows([]);
    setAutoWarning("");
    setPaperErrorLocal("");
    setSourcePicker(undefined);
    setCsvFilename("");
    setCsvColumns([]);
    setCsvRows([]);
    setCsvError("");
    setSelectedPoint(undefined);
  }, [comparison.id]);

  useEffect(() => {
    setPageInput(String(paperImage.page_number ?? ""));
  }, [paperImage.page_number]);

  function patchChart(next: ComparisonChart) {
    onChange(next);
  }

  function patchImages(side: "paper" | "run", patch: Record<string, unknown>) {
    const next = cloneChart(currentChart);
    next.images = {
      ...(next.images ?? {}),
      [side]: { ...(next.images?.[side] ?? {}), ...patch },
    };
    patchChart(next);
  }

  function patchSeries(patch: Partial<ChartSeries>) {
    const next = cloneChart(currentChart);
    next.series = { ...(next.series ?? emptySeries(comparison)), ...patch };
    patchChart(next);
  }

  function patchSeriesSide(side: "paper" | "run", patch: Record<string, unknown>) {
    const base = series[side];
    patchSeries({ [side]: { ...base, ...patch } } as Partial<ChartSeries>);
  }

  const pageNumber = paperImage.page_number;
  const paperPageParams = new URLSearchParams();
  if (pageNumber) paperPageParams.set("page", String(pageNumber));
  if (selectedPaperDocumentId) paperPageParams.set("document_id", String(selectedPaperDocumentId));
  const paperPageUrl = pageNumber
    ? `/api/research/comparisons/${comparison.id}/chart/paper-page?${paperPageParams.toString()}`
    : "";
  const runImageUrl = runImage.stored_name
    ? `/api/research/comparisons/${comparison.id}/chart/run-image?stored_name=${encodeURIComponent(runImage.stored_name)}`
    : "";
  const visibleCrop = dragRect ?? paperImage.crop ?? undefined;
  const resolutionConflict = comparison.fields.find((field) => field.key === "preprocessing")?.status === "mismatch";
  const duplicatePaperError = seriesRowsError(series.paper.rows);
  const duplicateRunError = seriesRowsError(series.run.rows);

  function loadPage() {
    const parsed = Number(pageInput);
    if (!Number.isInteger(parsed) || parsed < 1) {
      setPaperError("请输入有效的 PDF 页码");
      return;
    }
    setPaperError("");
    patchImages("paper", { document_id: selectedPaperDocumentId, page_number: parsed });
  }

  function eventPoint(event: ReactPointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: clamp((event.clientX - rect.left) / rect.width),
      y: clamp((event.clientY - rect.top) / rect.height),
    };
  }

  function startCrop(event: ReactPointerEvent<HTMLDivElement>) {
    if (final) return;
    const point = eventPoint(event);
    setDragStart(point);
    setDragRect({ x: point.x, y: point.y, width: 0, height: 0 });
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveCrop(event: ReactPointerEvent<HTMLDivElement>) {
    if (!dragStart) return;
    const point = eventPoint(event);
    setDragRect({
      x: Math.min(dragStart.x, point.x),
      y: Math.min(dragStart.y, point.y),
      width: Math.abs(point.x - dragStart.x),
      height: Math.abs(point.y - dragStart.y),
    });
  }

  function endCrop() {
    if (!dragStart) return;
    setDragStart(undefined);
    if (dragRect && dragRect.width >= 0.02 && dragRect.height >= 0.02) {
      patchImages("paper", { crop: dragRect });
    }
    setDragRect(undefined);
  }

  async function uploadRunImage(file?: File) {
    if (!file || final) return;
    setRunError("");
    const form = new FormData();
    form.append("upload", file);
    try {
      const uploaded = await api<ChartRunImageUpload>(
        `/research/comparisons/${comparison.id}/chart/run-image`,
        { method: "POST", body: form },
      );
      patchImages("run", { filename: uploaded.filename, stored_name: uploaded.stored_name });
    } catch (reason) {
      setRunError(reason instanceof Error ? reason.message : "运行侧图片上传失败");
    } finally {
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  async function extractPaperRows() {
    setAutoLoading(true);
    setAutoWarning("");
    setPaperErrorLocal("");
    try {
      const result = await api<ChartPaperRows>(
        `/research/comparisons/${comparison.id}/chart/paper-rows?document_id=${selectedPaperDocumentId}`,
        { method: "POST" },
      );
      setAutoRows(result.rows);
      setAutoWarning(result.warning);
    } catch (reason) {
      setAutoWarning(reason instanceof Error ? reason.message : "自动提取论文表格失败");
    } finally {
      setAutoLoading(false);
    }
  }

  function addPaperRow(row: ChartPaperRow) {
    setPaperErrorLocal("");
    patchSeriesSide("paper", { rows: [...series.paper.rows, { ...row, source_type: row.source_type || "auto" }] });
  }

  function addManualPaperRow() {
    if (!manualPaper.model.trim() || !manualPaper.value.trim()) {
      setPaperErrorLocal("请填写模型名和原值");
      return;
    }
    const value = parseNumberCell(manualPaper.value);
    if (value === null) {
      setPaperErrorLocal("论文数值格式无效");
      return;
    }
    const x = manualPaper.x.trim() ? parseNumberCell(manualPaper.x) : null;
    if (manualPaper.x.trim() && x === null) {
      setPaperErrorLocal("MACs 格式无效");
      return;
    }
    setPaperErrorLocal("");
    patchSeriesSide("paper", {
      rows: [...series.paper.rows, {
        model: manualPaper.model.trim(),
        x,
        value,
        raw_value: manualPaper.value.trim(),
        unit: manualPaper.unit.trim() || "%",
        source_excerpt: manualPaper.source.trim() || null,
        chunk_id: null,
        source_type: "manual",
      }],
    });
    setManualPaper({ model: "", x: "", value: "", unit: "%", source: "" });
  }

  function updatePaperRow(index: number, patch: Partial<ChartDataRow>) {
    const rows = series.paper.rows.map((row, rowIndex) => (
      rowIndex === index ? { ...row, ...patch, source_type: "manual" } : row
    ));
    patchSeriesSide("paper", { rows });
  }

  function removePaperRow(index: number) {
    patchSeriesSide("paper", { rows: series.paper.rows.filter((_, rowIndex) => rowIndex !== index) });
  }

  async function openSourcePicker(index: number) {
    if (sourcePicker === index) {
      setSourcePicker(undefined);
      return;
    }
    setSourcePicker(index);
    setSourceLoading(true);
    try {
      setSourceChunks(await api<ComparisonSourceChunk[]>(
        `/research/comparisons/${comparison.id}/source-chunks/paper?document_id=${selectedPaperDocumentId}`,
      ));
    } catch (reason) {
      setPaperErrorLocal(reason instanceof Error ? reason.message : "读取论文片段失败");
    } finally {
      setSourceLoading(false);
    }
  }

  function useSourceChunk(index: number, chunk: ComparisonSourceChunk) {
    updatePaperRow(index, {
      document_id: chunk.document_id ?? selectedPaperDocumentId,
      chunk_id: chunk.chunk_id,
      source_excerpt: chunk.content.slice(0, 500),
    });
    setSourcePicker(undefined);
  }

  function rebuildRunRows(
    rows: ChartCsvRow[],
    pairing: string,
    value: string,
    x: string,
    unit: string,
  ) {
    if (!pairing || !value) {
      setCsvError("");
      patchSeriesSide("run", { rows: [] });
      return;
    }
    const built: ChartDataRow[] = [];
    let error = "";
    for (const row of rows) {
      const model = row.values[pairing]?.trim() ?? "";
      if (!model) continue;
      const rawValue = row.values[value] ?? "";
      let parsedValue: number | null = null;
      if (rawValue.trim()) {
        parsedValue = parseNumberCell(rawValue);
        if (parsedValue === null) error ||= `第 ${row.line} 行 ${value} 不是有效数值`;
      }
      let parsedX: number | null = null;
      if (x && row.values[x]?.trim()) {
        parsedX = parseNumberCell(row.values[x]);
        if (parsedX === null) error ||= `第 ${row.line} 行 ${x} 不是有效数值`;
      }
      built.push({
        model,
        x: parsedX,
        value: parsedValue,
        raw_value: rawValue,
        unit,
        raw_row: row.values,
        source_line: row.line,
        source_type: "manual",
      });
    }
    const duplicateError = seriesRowsError(built);
    setCsvError(error || duplicateError);
    patchSeriesSide("run", {
      metric: comparison.metric,
      unit,
      x_axis: series.axis_mode,
      x_source: x ? `CSV 列 ${x}` : "CSV 配对键",
      rows: built,
    });
  }

  async function uploadCsv(file?: File) {
    if (!file || final) return;
    setCsvError("");
    const form = new FormData();
    form.append("upload", file);
    try {
      const result = await api<ChartCsvResult>(
        `/research/comparisons/${comparison.id}/chart/run-csv`,
        { method: "POST", body: form },
      );
      setCsvFilename(result.filename);
      setCsvColumns(result.columns);
      setCsvRows(result.rows);
      const pairing = result.columns.find((column) => /^(model|name|key)$/i.test(column))
        ?? result.columns[0] ?? "";
      const value = result.columns.find((column) => /top1|top-1|value|acc/i.test(column))
        ?? result.columns[1] ?? "";
      const x = result.columns.find((column) => /mac|flop|param/i.test(column)) ?? "";
      setPairingColumn(pairing);
      setValueColumn(value);
      setXColumn(x);
      rebuildRunRows(result.rows, pairing, value, x, runUnit);
    } catch (reason) {
      setCsvError(reason instanceof Error ? reason.message : "CSV 解析失败");
    }
  }

  function changeRunSelection(next: {
    pairing?: string; value?: string; x?: string; unit?: string;
  }) {
    const pairing = next.pairing ?? pairingColumn;
    const value = next.value ?? valueColumn;
    const x = next.x ?? xColumn;
    const unit = next.unit ?? runUnit;
    setPairingColumn(pairing);
    setValueColumn(value);
    setXColumn(x);
    setRunUnit(unit);
    rebuildRunRows(csvRows, pairing, value, x, unit);
  }

  const filteredAutoRows = autoRows.filter((row) =>
    !paperFilter.trim() || row.model.toLowerCase().includes(paperFilter.trim().toLowerCase()),
  );
  const saveDisabled = final || saving || !!csvError || !!duplicatePaperError || !!duplicateRunError || !!paperErrorLocal;
  const cropPreview = paperImage.crop && paperNatural && paperPageUrl
    ? <svg
      viewBox={`${paperImage.crop.x * paperNatural.width} ${paperImage.crop.y * paperNatural.height} ${paperImage.crop.width * paperNatural.width} ${paperImage.crop.height * paperNatural.height}`}
      className="mt-3 max-h-56 w-full rounded-xl border border-blue-200 bg-slate-50"
      role="img"
      aria-label="论文页面框选局部预览"
    >
      <image href={paperPageUrl} width={paperNatural.width} height={paperNatural.height} />
    </svg>
    : null;

  return <section aria-label="图表对照" className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-2xs sm:p-6">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h3 className="text-base font-semibold text-slate-900">图表对照</h3>
        <p className="mt-1 text-xs leading-5 text-slate-500">图像只作为人工依据，不发送给模型。结构化重绘按模型名配对，缺少的数据点留空。</p>
      </div>
      <div role="group" aria-label="图表对照模式" className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5">
        <button type="button" onClick={() => setTab("images")} className={cn("inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium", tab === "images" ? "bg-white text-slate-900 shadow-2xs" : "text-slate-600")}><ImageIcon className="size-3.5" />原图并排</button>
        <button type="button" onClick={() => setTab("series")} className={cn("inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium", tab === "series" ? "bg-white text-slate-900 shadow-2xs" : "text-slate-600")}><Table2 className="size-3.5" />表格 / CSV 重绘</button>
      </div>
    </div>

    {dirty && <p className="mt-3 rounded-xl bg-sky-50 px-3 py-2 text-xs text-sky-800">有尚未保存的图表修改，保存后更新图表和来源记录。</p>}

    {tab === "images" && <div className="mt-5 grid gap-5 lg:grid-cols-2">
      <div className="rounded-2xl border border-slate-200/90 bg-slate-50/40 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-semibold text-slate-900">论文原图</h4>
          <span className="text-xs text-slate-500">{paperDocuments.find((item) => item.id === selectedPaperDocumentId)?.filename ?? comparison.paper_name}</span>
        </div>
        <label className="mt-3 block text-xs font-medium text-slate-600">来源文件
          <select value={selectedPaperDocumentId} disabled={final} onChange={(event) => {
            const documentId = Number(event.target.value);
            patchImages("paper", { document_id: documentId, crop: null });
            setPaperNatural(undefined);
            setPaperError("");
          }} className="mt-1.5 h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 disabled:bg-slate-100">
            {paperDocuments.map((document) => <option key={document.id} value={document.id}>{document.filename}</option>)}
          </select>
        </label>
        <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_110px]">
          <label className="text-xs font-medium text-slate-600">图号
            <input value={paperImage.figure_label ?? ""} disabled={final} onChange={(event) => patchImages("paper", { figure_label: event.target.value })} placeholder="例如 Figure 1(b)" className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 disabled:bg-slate-100" />
          </label>
          <label className="text-xs font-medium text-slate-600">PDF 页码
            <div className="mt-1 flex gap-1.5">
              <input value={pageInput} disabled={final} onChange={(event) => setPageInput(event.target.value)} inputMode="numeric" className="min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 disabled:bg-slate-100" />
              <button type="button" disabled={final} onClick={loadPage} className="rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-medium text-blue-700 disabled:opacity-40">加载</button>
            </div>
          </label>
        </div>
        <div className="mt-3 flex items-center gap-3 text-xs text-slate-500">
          <span>缩放 {paperZoom}%</span>
          <input type="range" min="50" max="200" step="10" value={paperZoom} onChange={(event) => setPaperZoom(Number(event.target.value))} className="flex-1" aria-label="论文原图缩放" />
          {paperImage.crop && !final && <button type="button" onClick={() => patchImages("paper", { crop: null })} className="font-medium text-blue-700">清除框选</button>}
        </div>
        {paperPageUrl ? <div className="mt-3 max-h-[420px] overflow-auto rounded-xl border border-slate-200 bg-white p-2">
          <div
            className="relative inline-block select-none touch-none"
            style={{ width: `${paperZoom}%` }}
            onPointerDown={startCrop}
            onPointerMove={moveCrop}
            onPointerUp={endCrop}
          >
            <img
              src={paperPageUrl}
              alt={`${paperDocuments.find((item) => item.id === selectedPaperDocumentId)?.filename ?? comparison.paper_name} 第 ${pageNumber} 页`}
              draggable={false}
              onLoad={(event) => {
                setPaperError("");
                setPaperNatural({
                  width: event.currentTarget.naturalWidth,
                  height: event.currentTarget.naturalHeight,
                });
              }}
              onError={() => setPaperError("论文页面加载失败，请检查页码或 PDF 文件。")}
              className="block h-auto w-full rounded-lg"
            />
            {visibleCrop && <div
              className="pointer-events-none absolute border-2 border-blue-500 bg-blue-500/10"
              style={{
                left: `${visibleCrop.x * 100}%`,
                top: `${visibleCrop.y * 100}%`,
                width: `${visibleCrop.width * 100}%`,
                height: `${visibleCrop.height * 100}%`,
              }}
            />}
          </div>
        </div> : <div className="mt-3 rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-500">输入 PDF 页码并点击加载，可在页面上拖拽框选局部。</div>}
        {paperError && <p role="alert" className="mt-2 rounded-xl bg-amber-50 p-2.5 text-xs text-amber-800">{paperError}</p>}
        {cropPreview}
        <label className="mt-3 block text-xs font-medium text-slate-600">来源说明 / 复核备注
          <textarea value={paperImage.note ?? ""} disabled={final} onChange={(event) => patchImages("paper", { note: event.target.value })} rows={2} placeholder="例如：论文第 1 页右侧 Figure 1(b)，数值以 Table 1 为准。" className="mt-1 w-full resize-y rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 disabled:bg-slate-100" />
        </label>
      </div>

      <div className="rounded-2xl border border-slate-200/90 bg-slate-50/40 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-sm font-semibold text-slate-900">运行侧图片</h4>
          <span className="text-xs text-slate-500">{runImage.filename || "尚未上传"}</span>
        </div>
        <input ref={fileInput} type="file" accept="image/png,image/jpeg" disabled={final} onChange={(event) => void uploadRunImage(event.target.files?.[0])} className="sr-only" aria-label="上传运行侧图片" />
        <button type="button" disabled={final} onClick={() => fileInput.current?.click()} className="mt-3 inline-flex items-center gap-2 rounded-xl border border-dashed border-slate-300 bg-white px-3 py-2 text-xs font-medium text-blue-700 disabled:opacity-40"><Upload className="size-4" />选择 PNG / JPG</button>
        <div className="mt-3 flex items-center gap-3 text-xs text-slate-500">
          <span>缩放 {runZoom}%</span>
          <input type="range" min="50" max="200" step="10" value={runZoom} onChange={(event) => setRunZoom(Number(event.target.value))} className="flex-1" aria-label="运行侧图片缩放" />
        </div>
        {runImageUrl ? <div className="mt-3 max-h-[420px] overflow-auto rounded-xl border border-slate-200 bg-white p-2">
          <img
            src={runImageUrl}
            alt={`运行侧图片 ${runImage.filename ?? ""}`}
            onLoad={() => setRunError("")}
            onError={() => setRunError("运行侧图片加载失败，请重新上传。")}
            style={{ width: `${runZoom}%` }}
            className="block h-auto rounded-lg"
          />
        </div> : <div className="mt-3 rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-500">上传运行侧 PNG 或 JPG，与论文原图并排查看。</div>}
        {runError && <p role="alert" className="mt-2 rounded-xl bg-amber-50 p-2.5 text-xs text-amber-800">{runError}</p>}
        <label className="mt-3 block text-xs font-medium text-slate-600">来源说明 / 复核备注
          <textarea value={runImage.note ?? ""} disabled={final} onChange={(event) => patchImages("run", { note: event.target.value })} rows={2} placeholder="例如：timm ImageNet-1K 验证图，注意纵轴和横轴。" className="mt-1 w-full resize-y rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-800 disabled:bg-slate-100" />
        </label>
      </div>
    </div>}

    {tab === "series" && <div className="mt-5 space-y-5">
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200/90 bg-slate-50/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-semibold text-slate-900">论文表格数据</h4>
            <button type="button" disabled={final || autoLoading} onClick={() => void extractPaperRows()} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-blue-700 disabled:opacity-40">{autoLoading ? <LoaderCircle className="size-3.5 animate-spin" /> : <Table2 className="size-3.5" />}从目标表提取多行</button>
          </div>
          {autoWarning && <p className="mt-2 rounded-xl bg-amber-50 p-2.5 text-xs text-amber-800">{autoWarning}</p>}
          {autoRows.length > 0 && <div className="mt-3">
            <input value={paperFilter} onChange={(event) => setPaperFilter(event.target.value)} placeholder="筛选模型名，例如 MambaOut" className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs" />
            <div className="mt-2 max-h-48 space-y-1.5 overflow-y-auto">
              {filteredAutoRows.slice(0, 40).map((row) => {
                const added = series.paper.rows.some((item) => normalizedKey(item.model) === normalizedKey(row.model) && item.chunk_id === row.chunk_id);
                return <div key={`${row.model}-${row.chunk_id ?? "manual"}`} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs">
                  <span className="min-w-0 flex-1"><strong className="text-slate-800">{row.model}</strong><span className="ml-2 tabular-nums text-slate-600">{row.raw_value}</span>{row.x !== null && row.x !== undefined && <span className="ml-2 text-slate-500">MACs {row.x}</span>}</span>
                  <button type="button" disabled={final || added} onClick={() => addPaperRow(row)} className="shrink-0 font-medium text-blue-700 disabled:text-slate-400">{added ? "已加入" : "加入"}</button>
                </div>;
              })}
            </div>
          </div>}
          <div className="mt-4 rounded-xl border border-slate-200 bg-white p-3">
            <p className="text-xs font-semibold text-slate-700">人工补充一行</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <input value={manualPaper.model} disabled={final} onChange={(event) => setManualPaper((previous) => ({ ...previous, model: event.target.value }))} placeholder="模型名" className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs" />
              <input value={manualPaper.value} disabled={final} onChange={(event) => setManualPaper((previous) => ({ ...previous, value: event.target.value }))} placeholder="论文原值，如 82.7" className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs" />
              <input value={manualPaper.x} disabled={final} onChange={(event) => setManualPaper((previous) => ({ ...previous, x: event.target.value }))} placeholder="MACs（可选）" className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs" />
              <input value={manualPaper.unit} disabled={final} onChange={(event) => setManualPaper((previous) => ({ ...previous, unit: event.target.value }))} placeholder="单位，如 %" className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs" />
              <input value={manualPaper.source} disabled={final} onChange={(event) => setManualPaper((previous) => ({ ...previous, source: event.target.value }))} placeholder="原文摘录" className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs sm:col-span-2" />
            </div>
            <button type="button" disabled={final} onClick={addManualPaperRow} className="mt-2 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40">添加人工行</button>
            {paperErrorLocal && <p role="alert" className="mt-2 text-xs text-amber-800">{paperErrorLocal}</p>}
            {duplicatePaperError && <p role="alert" className="mt-2 text-xs text-amber-800">{duplicatePaperError}</p>}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/90 bg-slate-50/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-semibold text-slate-900">运行 CSV</h4>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-blue-700">
              <FileSpreadsheet className="size-3.5" />导入 CSV
              <input type="file" accept=".csv,text/csv" disabled={final} onChange={(event) => void uploadCsv(event.target.files?.[0])} className="sr-only" aria-label="导入运行 CSV" />
            </label>
          </div>
          {csvFilename && <p className="mt-2 text-xs text-slate-500">已读取 {csvFilename} · {csvRows.length} 行</p>}
          {csvColumns.length > 0 && <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <label className="text-xs font-medium text-slate-600">配对列
              <select value={pairingColumn} disabled={final} onChange={(event) => changeRunSelection({ pairing: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"><option value="">请选择</option>{csvColumns.map((column) => <option key={column} value={column}>{column}</option>)}</select>
            </label>
            <label className="text-xs font-medium text-slate-600">数值列
              <select value={valueColumn} disabled={final} onChange={(event) => changeRunSelection({ value: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"><option value="">请选择</option>{csvColumns.map((column) => <option key={column} value={column}>{column}</option>)}</select>
            </label>
            <label className="text-xs font-medium text-slate-600">数值横轴列（可选）
              <select value={xColumn} disabled={final} onChange={(event) => changeRunSelection({ x: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"><option value="">不使用</option>{csvColumns.map((column) => <option key={column} value={column}>{column}</option>)}</select>
            </label>
            <label className="text-xs font-medium text-slate-600">单位
              <input value={runUnit} disabled={final} onChange={(event) => changeRunSelection({ unit: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs" />
            </label>
          </div>}
          {csvError && <p role="alert" className="mt-2 rounded-xl bg-amber-50 p-2.5 text-xs text-amber-800">{csvError}</p>}
          {csvRows.length > 0 && <div className="mt-3 max-h-40 overflow-auto rounded-xl border border-slate-200 bg-white">
            <table className="w-full text-left text-[11px]">
              <thead className="bg-slate-50 text-slate-500"><tr><th className="px-2 py-1.5">行</th>{csvColumns.slice(0, 5).map((column) => <th key={column} className="px-2 py-1.5">{column}</th>)}</tr></thead>
              <tbody className="divide-y divide-slate-100">{csvRows.slice(0, 20).map((row) => <tr key={row.line}><td className="px-2 py-1.5 tabular-nums text-slate-500">{row.line}</td>{csvColumns.slice(0, 5).map((column) => <td key={column} className="px-2 py-1.5 text-slate-700">{row.values[column]}</td>)}</tr>)}</tbody>
            </table>
          </div>}
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200/90 bg-white p-4">
        <h4 className="text-sm font-semibold text-slate-900">已核实的数据行</h4>
        <div className="mt-3 grid gap-3 lg:grid-cols-2">
          <div>
            <p className="text-xs font-semibold text-slate-600">论文行（{series.paper.rows.length}）</p>
            <div className="mt-2 space-y-2">
              {series.paper.rows.length === 0 && <p className="rounded-xl border border-dashed border-slate-200 p-4 text-xs text-slate-500">尚未加入论文数据。</p>}
              {series.paper.rows.map((row, index) => <div key={`${row.model}-${index}`} className="rounded-xl border border-slate-200 bg-slate-50/50 p-2.5">
                <div className="grid gap-1.5 sm:grid-cols-2">
                  <input value={row.model} disabled={final} onChange={(event) => updatePaperRow(index, { model: event.target.value })} aria-label={`论文模型 ${index + 1}`} className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs" />
                  <input value={row.raw_value ?? ""} disabled={final} onChange={(event) => updatePaperRow(index, { raw_value: event.target.value, value: parseNumberCell(event.target.value) })} aria-label={`论文原值 ${index + 1}`} className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs tabular-nums" />
                  <input value={row.x ?? ""} disabled={final} onChange={(event) => updatePaperRow(index, { x: event.target.value.trim() ? parseNumberCell(event.target.value) : null })} aria-label={`论文 MACs ${index + 1}`} placeholder="MACs（可选）" className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs" />
                  <div className="flex items-center gap-1.5">
                    <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-medium", row.source_type === "auto" ? "bg-blue-50 text-blue-700" : "bg-amber-50 text-amber-800")}>{row.source_type === "auto" ? "自动" : "人工"}</span>
                    <button type="button" disabled={final} onClick={() => void openSourcePicker(index)} className="text-xs font-medium text-blue-700 disabled:opacity-40">选择原文</button>
                    <button type="button" disabled={final} onClick={() => removePaperRow(index)} className="ml-auto text-slate-400 hover:text-red-600 disabled:opacity-40" aria-label={`移除论文行 ${index + 1}`}><Trash2 className="size-3.5" /></button>
                  </div>
                </div>
                <textarea value={row.source_excerpt ?? ""} disabled={final} onChange={(event) => updatePaperRow(index, { source_excerpt: event.target.value || null })} rows={2} placeholder="论文原文摘录" className="mt-1.5 w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs" />
                {sourcePicker === index && <div className="mt-2 max-h-40 space-y-1 overflow-y-auto rounded-lg border border-blue-100 bg-blue-50/40 p-2">
                  {sourceLoading ? <p className="text-xs text-slate-500">正在读取论文片段…</p> : sourceChunks.slice(0, 12).map((chunk) => <button type="button" key={chunk.chunk_id} onClick={() => useSourceChunk(index, chunk)} className="block w-full rounded-lg bg-white p-2 text-left text-[11px] text-slate-700 hover:border-blue-300 border border-transparent"><strong className="block text-slate-500">片段 #{chunk.chunk_id} · 第 {chunk.ordinal + 1} 段{chunkLocation(chunk) ? ` · ${chunkLocation(chunk)}` : ""}</strong><span className="mt-1 block max-h-16 overflow-hidden whitespace-pre-wrap">{chunk.content.slice(0, 180)}…</span></button>)}
                </div>}
              </div>)}
            </div>
          </div>
          <div>
            <p className="text-xs font-semibold text-slate-600">CSV 行（{series.run.rows.length}）</p>
            <div className="mt-2 space-y-1.5">
              {series.run.rows.length === 0 && <p className="rounded-xl border border-dashed border-slate-200 p-4 text-xs text-slate-500">导入 CSV 并选择配对列、数值列后生成。</p>}
              {series.run.rows.map((row, index) => <div key={`${row.model}-${index}`} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/50 px-2.5 py-2 text-xs">
                <span className="min-w-0 flex-1 truncate font-medium text-slate-800">{row.model}</span>
                <span className="tabular-nums text-slate-600">{row.raw_value || "缺失"}</span>
                <span className="text-slate-400">行 {row.source_line ?? "—"}</span>
              </div>)}
            </div>
          </div>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200/90 bg-slate-50/40 p-4">
        <h4 className="text-sm font-semibold text-slate-900">配对与坐标确认</h4>
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <label className="text-xs font-medium text-slate-600">横轴模式
            <select value={series.axis_mode} disabled={final} onChange={(event) => {
              const axisMode = event.target.value as "model" | "macs_g";
              patchSeries({
                axis_mode: axisMode,
                paper: { ...series.paper, x_axis: axisMode },
                run: { ...series.run, x_axis: axisMode },
              });
            }} className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm">
              <option value="model">按模型名（类别轴，论文顺序）</option>
              <option value="macs_g">按论文 MACs（数值轴）</option>
            </select>
          </label>
          <label className="text-xs font-medium text-slate-600">论文坐标来源
            <input value={series.paper.x_source} disabled={final} onChange={(event) => patchSeriesSide("paper", { x_source: event.target.value })} placeholder="例如 Table 1 的 MACs 列" className="mt-1 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm" />
          </label>
        </div>
        {series.axis_mode === "macs_g" && <div className="mt-3 rounded-xl border border-slate-200 bg-white p-3 text-xs">
          <label className="flex items-start gap-2">
            <input type="checkbox" checked={series.borrow_paper_macs} disabled={final || resolutionConflict} onChange={(event) => patchSeries({ borrow_paper_macs: event.target.checked })} className="mt-0.5" />
            <span><strong className="text-slate-800">借用论文同型号 MACs 作为运行侧横坐标</strong><span className="mt-1 block text-slate-500">仅在分辨率等条件一致时可用。选择后会明确标注“论文目标表 MACs”，不会伪造 288 等不同分辨率的计算量。</span></span>
          </label>
          {resolutionConflict && <p role="alert" className="mt-2 rounded-lg bg-red-50 p-2 text-red-800">当前两侧存在分辨率或评估方式冲突，禁止借用论文 MACs。</p>}
        </div>}
        <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-xs">
          <label className="inline-flex items-center gap-2"><input type="checkbox" checked={series.axis_confirmed} disabled={final} onChange={(event) => patchSeries({ axis_confirmed: event.target.checked })} />已确认两侧横轴对应</label>
          <label className="inline-flex items-center gap-2"><input type="checkbox" checked={series.unit_confirmed} disabled={final} onChange={(event) => patchSeries({ unit_confirmed: event.target.checked })} />已确认两侧单位对应</label>
        </div>
        <label className="mt-3 block text-xs font-medium text-slate-600">图表备注
          <textarea value={series.notes} disabled={final} onChange={(event) => patchSeries({ notes: event.target.value })} rows={2} placeholder="例如：CSV 已逆序，按 model 配对；288 与 224 分辨率不同，仅并列展示。" className="mt-1 w-full resize-y rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm" />
        </label>
      </div>

      {currentChart.view ? <ChartPlot view={currentChart.view} series={series} selected={selectedPoint} onSelect={setSelectedPoint} /> : <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50/50 p-6 text-center text-xs leading-5 text-slate-500">保存图表对照后，将在这里显示配对数、差值表和数据点来源。缺少的型号会留空，不会补零。</div>}
    </div>}

    {(error || notice) && <div className="mt-4 space-y-2">
      {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-xs text-red-700">{error}</p>}
      {notice && <p role="status" className="rounded-xl bg-blue-50 p-3 text-xs text-blue-800">{notice}</p>}
    </div>}

    <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
      <p className="text-xs text-slate-500">{final ? "图表对照已随记录归档，当前为只读。" : "图像仅作人工依据，不参与自动抽取；结构化数据会随记录保存。"}</p>
      {!final && <button type="button" disabled={saveDisabled} onClick={() => void onSave()} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-medium text-white shadow-xs hover:bg-blue-700 disabled:opacity-40">{saving ? <LoaderCircle className="size-4 animate-spin" /> : <Save className="size-4" />}{saving ? "保存中…" : "保存图表对照"}</button>}
    </div>
  </section>;
}

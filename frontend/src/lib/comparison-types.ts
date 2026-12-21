export type ComparisonFieldKey =
  | "dataset" | "version" | "split" | "model" | "training" | "preprocessing"
  | "seed" | "metric" | "unit" | "value";

export type ComparisonStatus = "pending" | "confirmed";
export type FieldStatus = "aligned" | "mismatch" | "questionable" | "unknown";
export type ReviewStatus = "pending" | "confirmed" | "unresolved";

export type ComparisonTarget = {
  model?: string | null;
  table?: string | null;
  qualifier?: string | null;
};

export type ComparabilityStatus = "conflict" | "insufficient" | "questionable" | "comparable";
export type ComparabilityReasonKind = "conflict" | "missing" | "uncertain";

export type ComparabilityReason = {
  field: string;
  kind: ComparabilityReasonKind;
  message: string;
};

export type ComparisonComparability = {
  material_notice?: string | null;
  status: ComparabilityStatus;
  reasons: ComparabilityReason[];
  coverage?: {
    scope?: string;
    complete?: boolean;
    pending_conditions?: string[];
    message?: string;
  } | null;
  numeric?: {
    paper_value?: string | null;
    run_value?: string | null;
    unit?: string | null;
    metric_direction?: "higher_is_better" | "lower_is_better" | "unknown";
    delta?: string | null;
    delta_unit?: string | null;
    mode?: "direct" | "reference" | "none";
    note?: string;
  } | null;
};

export type ComparisonEvidence = {
  value: string | null;
  excerpt: string | null;
  chunk_id: number | null;
  document_id?: number | null;
  source_type?: string | null;
  location?: Record<string, string> | null;
  scope?: string | null;
};

export type ComparisonSourceChunk = {
  chunk_id: number;
  ordinal: number;
  content: string;
  document_id?: number | null;
  filename?: string | null;
  page_number?: number | null;
  section?: string | null;
  table_label?: string | null;
  figure_label?: string | null;
  location?: Record<string, string> | null;
  scope?: string | null;
};

export type ComparisonEvidenceContext = {
  filename: string;
  chunk_id: number;
  ordinal: number;
  content: string;
  page_number: number | null;
  document_id?: number | null;
  section?: string | null;
  table_label?: string | null;
  figure_label?: string | null;
  location?: Record<string, string> | null;
  scope?: string | null;
};

export type ComparisonField = {
  key: ComparisonFieldKey;
  label: string;
  paper: ComparisonEvidence;
  run: ComparisonEvidence;
  status: FieldStatus;
  review_status: ReviewStatus;
  note: string;
};

export type ComparisonExtraCondition = {
  key: string;
  label: string;
  paper: ComparisonEvidence;
  run: ComparisonEvidence;
  status: FieldStatus;
  review_status: ReviewStatus;
  note: string;
  scope?: string;
};

export type ComparisonMaterial = {
  document_id: number;
  filename?: string | null;
  side?: "paper" | "run";
  role?: string | null;
};

export type Comparison = {
  id: number;
  conversation_id: number;
  revision: number;
  metric: string;
  paper_document_id: number;
  run_document_id: number;
  paper_document_ids?: number[];
  run_document_ids?: number[];
  materials?: ComparisonMaterial[];
  paper_name: string;
  run_name: string;
  provider_id: number | null;
  status: ComparisonStatus;
  target?: ComparisonTarget | null;
  comparability?: ComparisonComparability | null;
  chart?: ComparisonChart | null;
  fields: ComparisonField[];
  extra_conditions?: ComparisonExtraCondition[];
  created_at: string;
};

export type ChartCrop = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type ChartPaperImage = {
  document_id?: number | null;
  page_number?: number | null;
  figure_label?: string;
  crop?: ChartCrop | null;
  note?: string;
};

export type ChartRunImage = {
  filename?: string;
  stored_name?: string;
  note?: string;
};

export type ChartImages = {
  paper?: ChartPaperImage | null;
  run?: ChartRunImage | null;
};

export type ChartDataRow = {
  model: string;
  x?: number | null;
  value?: number | null;
  raw_value?: string;
  unit?: string;
  source_excerpt?: string | null;
  document_id?: number | null;
  chunk_id?: number | null;
  source_type?: "auto" | "manual";
  table?: string;
  raw_row?: Record<string, string> | null;
  source_line?: number | null;
};

export type ChartSeriesSide = {
  metric: string;
  unit: string;
  x_axis: "model" | "macs_g";
  x_source: string;
  rows: ChartDataRow[];
};

export type ChartSeries = {
  paper: ChartSeriesSide;
  run: ChartSeriesSide;
  axis_mode: "model" | "macs_g";
  axis_confirmed: boolean;
  unit_confirmed: boolean;
  borrow_paper_macs: boolean;
  notes: string;
};

export type ChartPoint = {
  model: string;
  paper_value?: number | null;
  run_value?: number | null;
  paper_raw?: string;
  run_raw?: string;
  delta?: number | null;
  delta_text?: string;
  paper_x?: number | null;
  run_x?: number | null;
  run_x_source?: string;
  missing_run?: boolean;
  paper_excerpt?: string | null;
  paper_chunk_id?: number | null;
  paper_document_id?: number | null;
  run_raw_row?: Record<string, string> | null;
  run_source_line?: number | null;
};

export type ChartView = {
  points: ChartPoint[];
  overlay_allowed: boolean;
  block_reason: string;
  delta_mode: "direct" | "reference" | "none";
  unit: string;
  metric: string;
  x_axis: "model" | "macs_g";
  rounding_note: string;
  unmatched_run: string[];
};

export type ComparisonChart = {
  images?: ChartImages | null;
  series?: ChartSeries | null;
  view?: ChartView | null;
};

export type ChartRunImageUpload = {
  filename: string;
  stored_name: string;
};

export type ChartCsvRow = {
  line: number;
  values: Record<string, string>;
};

export type ChartCsvResult = {
  filename: string;
  columns: string[];
  rows: ChartCsvRow[];
};

export type ChartPaperRow = {
  model: string;
  x?: number | null;
  value?: number | null;
  raw_value: string;
  unit: string;
  source_excerpt: string;
  document_id?: number | null;
  table?: string;
  chunk_id?: number | null;
  source_type: "auto" | "manual";
};

export type ChartPaperRows = {
  rows: ChartPaperRow[];
  warning: string;
};

export type ComparisonCreatePayload = {
  paper_document_id: number;
  run_document_id: number;
  paper_document_ids: number[];
  run_document_ids: number[];
  provider_id: number;
  metric: string;
  goal?: string;
  target?: ComparisonTarget;
};

export type ComparisonFieldSourcePayload = {
  excerpt: string | null;
  chunk_id: number | null;
  document_id?: number | null;
};

export type ComparisonFieldUpdatePayload = {
  key: ComparisonFieldKey;
  paper_value: string | null;
  run_value: string | null;
  paper_source: ComparisonFieldSourcePayload;
  run_source: ComparisonFieldSourcePayload;
  review_status: ReviewStatus;
  note: string;
};

export type ComparisonPatchPayload = {
  expected_revision: number;
  updates?: ComparisonFieldUpdatePayload[];
  confirm?: boolean;
  paper_document_ids?: number[];
  run_document_ids?: number[];
};

export type ComparisonListItem = Pick<
  Comparison,
  "id" | "conversation_id" | "metric" | "target" | "paper_name" | "run_name"
  | "status" | "created_at" | "revision" | "paper_document_ids" | "run_document_ids"
>;

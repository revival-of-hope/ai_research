"""Public comparison contract. Untrusted model output is never returned unchecked."""

import math
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.domain.comparison import FieldKey


class PaperTarget(BaseModel):
    model: str | None = Field(default=None, max_length=100)
    table: str | None = Field(default=None, max_length=40)
    qualifier: str | None = Field(default=None, max_length=160)

    @field_validator("model", "table", "qualifier")
    @classmethod
    def strip_hint(cls, value: str | None) -> str | None:
        return (value.strip() or None) if value is not None else None


class ComparisonCreate(BaseModel):
    paper_document_id: int = Field(gt=0)
    run_document_id: int = Field(gt=0)
    provider_id: int = Field(gt=0)
    metric: str = Field(min_length=1, max_length=120)
    target: PaperTarget | None = None


class EvidencePublic(BaseModel):
    value: str | None = None
    excerpt: str | None = None
    chunk_id: int | None = None


class EvidenceContext(BaseModel):
    filename: str
    chunk_id: int
    ordinal: int
    content: str
    page_number: int | None = None


class ComparisonSourceChunk(BaseModel):
    chunk_id: int
    ordinal: int
    content: str


class EvidenceReferenceUpdate(BaseModel):
    excerpt: str | None = Field(default=None, max_length=500)
    chunk_id: int | None = Field(default=None, gt=0)


class ComparedFieldPublic(BaseModel):
    key: FieldKey
    label: str
    paper: EvidencePublic
    run: EvidencePublic
    status: Literal["aligned", "mismatch", "questionable", "unknown"]
    review_status: Literal["pending", "confirmed", "unresolved"]
    note: str = ""


class ComparabilityReason(BaseModel):
    field: FieldKey
    kind: Literal["conflict", "missing", "uncertain"]
    message: str


class ComparabilityNumeric(BaseModel):
    paper_value: str | None = None
    run_value: str | None = None
    unit: str | None = None
    metric_direction: Literal["higher_is_better", "lower_is_better", "unknown"] = "unknown"
    delta: str | None = None
    delta_unit: str | None = None
    mode: Literal["direct", "reference", "none"] = "none"
    note: str = ""


class ComparabilityPublic(BaseModel):
    status: Literal["conflict", "insufficient", "questionable", "comparable"]
    reasons: list[ComparabilityReason]
    numeric: ComparabilityNumeric | None = None


class ChartCrop(BaseModel):
    x: float = Field(ge=0, le=1)
    y: float = Field(ge=0, le=1)
    width: float = Field(gt=0, le=1)
    height: float = Field(gt=0, le=1)

    @model_validator(mode="after")
    def within_page(self):
        if not all(math.isfinite(value) for value in (self.x, self.y, self.width, self.height)):
            raise ValueError("框选坐标必须是有限数值")
        if self.x + self.width > 1.0001 or self.y + self.height > 1.0001:
            raise ValueError("框选区域必须位于页面范围内")
        return self


class ChartPaperImage(BaseModel):
    document_id: int | None = None
    page_number: int | None = Field(default=None, ge=1)
    figure_label: str = Field(default="", max_length=120)
    crop: ChartCrop | None = None
    note: str = Field(default="", max_length=1000)


class ChartRunImage(BaseModel):
    filename: str = Field(default="", max_length=255)
    stored_name: str = Field(default="", max_length=255)
    note: str = Field(default="", max_length=1000)


class ChartImages(BaseModel):
    paper: ChartPaperImage | None = None
    run: ChartRunImage | None = None


class ChartDataRow(BaseModel):
    model: str = Field(min_length=1, max_length=200)
    x: float | None = None
    value: float | None = None
    raw_value: str = Field(default="", max_length=100)
    unit: str = Field(default="", max_length=40)
    source_excerpt: str | None = Field(default=None, max_length=1000)
    chunk_id: int | None = Field(default=None, gt=0)
    source_type: Literal["auto", "manual"] = "manual"
    raw_row: dict[str, str] | None = None
    source_line: int | None = Field(default=None, ge=1)

    @field_validator("model", "unit", "raw_value")
    @classmethod
    def strip_chart_text(cls, value: str) -> str:
        return value.strip()

    @field_validator("x", "value")
    @classmethod
    def finite_chart_number(cls, value: float | None) -> float | None:
        if value is not None and not math.isfinite(value):
            raise ValueError("图表数值必须是有限数值")
        return value


class ChartSeriesSide(BaseModel):
    metric: str = Field(default="", max_length=120)
    unit: str = Field(default="", max_length=40)
    x_axis: Literal["model", "macs_g"] = "model"
    x_source: str = Field(default="", max_length=120)
    rows: list[ChartDataRow] = Field(default_factory=list, max_length=500)


class ChartSeries(BaseModel):
    paper: ChartSeriesSide
    run: ChartSeriesSide
    axis_mode: Literal["model", "macs_g"] = "model"
    axis_confirmed: bool = False
    unit_confirmed: bool = False
    borrow_paper_macs: bool = False
    notes: str = Field(default="", max_length=2000)


class ChartPoint(BaseModel):
    model: str
    paper_value: float | None = None
    run_value: float | None = None
    paper_raw: str = ""
    run_raw: str = ""
    delta: float | None = None
    delta_text: str = ""
    paper_x: float | None = None
    run_x: float | None = None
    run_x_source: str = ""
    missing_run: bool = False
    paper_excerpt: str | None = None
    paper_chunk_id: int | None = None
    run_raw_row: dict[str, str] | None = None
    run_source_line: int | None = None


class ChartView(BaseModel):
    points: list[ChartPoint] = Field(default_factory=list)
    overlay_allowed: bool = False
    block_reason: str = ""
    delta_mode: Literal["direct", "reference", "none"] = "none"
    unit: str = ""
    metric: str = ""
    x_axis: Literal["model", "macs_g"] = "model"
    rounding_note: str = ""
    unmatched_run: list[str] = Field(default_factory=list)


class ChartComparison(BaseModel):
    images: ChartImages | None = None
    series: ChartSeries | None = None
    view: ChartView | None = None


class ChartRunImageUpload(BaseModel):
    filename: str
    stored_name: str


class ChartCsvRow(BaseModel):
    line: int
    values: dict[str, str]


class ChartCsvResult(BaseModel):
    filename: str
    columns: list[str]
    rows: list[ChartCsvRow]


class ChartPaperRow(BaseModel):
    model: str
    x: float | None = None
    value: float | None = None
    raw_value: str
    unit: str = ""
    source_excerpt: str
    chunk_id: int | None = None
    source_type: Literal["auto", "manual"] = "auto"


class ChartPaperRows(BaseModel):
    rows: list[ChartPaperRow]
    warning: str = ""


class ComparisonPublic(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    conversation_id: int
    metric: str
    target: PaperTarget | None = None
    comparability: ComparabilityPublic | None = None
    chart: ChartComparison | None = None
    paper_document_id: int
    run_document_id: int
    paper_name: str
    run_name: str
    provider_id: int | None
    status: Literal["pending", "confirmed"]
    fields: list[ComparedFieldPublic]
    created_at: datetime


class ComparisonSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    conversation_id: int
    metric: str
    target: PaperTarget | None = None
    paper_name: str
    run_name: str
    status: Literal["pending", "confirmed"]
    created_at: datetime


class FieldReview(BaseModel):
    key: FieldKey
    paper_value: str | None = Field(max_length=500)
    run_value: str | None = Field(max_length=500)
    paper_source: EvidenceReferenceUpdate | None = None
    run_source: EvidenceReferenceUpdate | None = None
    review_status: Literal["confirmed", "unresolved"]
    note: str = Field(default="", max_length=1000)


class ComparisonUpdate(BaseModel):
    updates: list[FieldReview] = Field(default_factory=list)
    confirm: bool = False

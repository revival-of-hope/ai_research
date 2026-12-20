"""UC08 application use cases: candidate extraction, review and confirmation."""

from __future__ import annotations

import asyncio
import csv
import io
import logging
import re
import time
from collections.abc import Awaitable, Callable
from itertools import groupby
from pathlib import Path

from app.application.repo.comparison import ChartFiles
from app.application.uow.comparison import ComparisonUnitOfWork
from app.domain.chart import (
    build_chart_view,
    validate_chart_paper_evidence,
    validate_chart_series,
)
from app.domain.comparison import (
    FIELD_LABELS,
    ComparedField,
    ComparisonConflict,
    ComparisonNotFound,
    ComparisonTimeout,
    Evidence,
    EvidenceExtractionError,
    assess_comparability,
    build_fields,
    confirm_fields,
    field_dicts,
    normalize_source_text,
    read_fields,
    reconcile_fields,
    source_contains_excerpt,
    update_field,
)
from app.domain.paper_target import locate_paper_result
from app.domain.research import ProviderConfig

Extractor = Callable[[ProviderConfig, dict, str], Awaitable[dict[str, Evidence]]]
logger = logging.getLogger(__name__)

# Existing integrations can still send the documented single-string table target.
_LEGACY_TARGET = re.compile(
    r"^(?P<metric>.*?)\s*\(target model\s+(?P<model>[^;]+);\s*"
    r"(?P<table>Table\s+\d+[a-z]?)(?:,\s*(?P<qualifier>.*))?\)$",
    re.IGNORECASE,
)
_VERSION_REQUEST = re.compile(r"\b(?:version|release|ILSVRC[- ]?20\d\d)\b", re.IGNORECASE)
_SEED_REQUEST = re.compile(
    r"\b(?:same|identical|fixed)\s+(?:random\s+)?seed\b|同种子|相同随机种子|指定种子|复验",
    re.IGNORECASE,
)


async def _extract_pair(
    extractor: Extractor, provider: ProviderConfig,
    paper: dict, run: dict, metric: str,
) -> tuple[dict[str, Evidence], dict[str, Evidence]]:
    tasks = (
        asyncio.create_task(_extract_side(extractor, provider, paper, metric, "论文")),
        asyncio.create_task(_extract_side(extractor, provider, run, metric, "运行摘要")),
    )
    try:
        paper_fields, run_fields = await asyncio.gather(*tasks)
        return paper_fields, run_fields
    except BaseException:
        for task in tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        raise


async def _extract_side(
    extractor: Extractor, provider: ProviderConfig, source: dict, metric: str, label: str,
) -> dict[str, Evidence]:
    try:
        return await extractor(provider, source, metric)
    except Exception as error:
        # Preserve cancellation; distinguish a failed paper from a failed run.
        if isinstance(error, EvidenceExtractionError):
            raise EvidenceExtractionError(f"{label}读取失败：{error}") from None
        raise


def _verified_fields(source: dict, values: dict[str, Evidence]) -> dict[str, Evidence]:
    chunks = {chunk["id"]: chunk["content"] for chunk in source["chunks"]}
    return {
        key: evidence
        for key, evidence in values.items()
        if key in FIELD_LABELS
        and evidence.chunk_id in chunks
        and evidence.value
        and evidence.excerpt
        and source_contains_excerpt(chunks[evidence.chunk_id], evidence.excerpt)
        and (key != "value" or _value_evidence_supported(evidence))
    }


def _value_evidence_supported(evidence: Evidence) -> bool:
    """Require the reported numeric value to occur in its own excerpt."""
    value = normalize_source_text(evidence.value)
    excerpt = normalize_source_text(evidence.excerpt)
    if not value or not excerpt:
        return False
    value_numbers = set(re.findall(r"[+-]?\d+(?:\.\d+)?", value.replace(",", "")))
    excerpt_numbers = set(re.findall(r"[+-]?\d+(?:\.\d+)?", excerpt.replace(",", "")))
    return bool(value_numbers) and value_numbers <= excerpt_numbers


def _paper_metric(metric: str) -> str:
    legacy = _LEGACY_TARGET.fullmatch(metric)
    return legacy["metric"] if legacy else metric


def _paper_evidence(
    metric: str, target: dict, chunks: list[dict], row: Evidence | None = None,
) -> dict[str, Evidence]:
    selection = (row.chunk_id, row.excerpt) if row and row.chunk_id is not None and row.excerpt else None
    model = target.get("model")
    if not model and selection:
        match = re.match(r"[•*\s]*(\S+)", selection[1])
        model = match[1] if match else None
    results = []
    # Ranked fragments can have gaps. A caption across a gap cannot prove a row's table.
    blocks = groupby(enumerate(chunks), key=lambda pair: pair[1]["ordinal"] - pair[0])
    metric_context = [(chunk["id"], chunk["content"]) for chunk in chunks]
    for _, block in blocks:
        result = locate_paper_result(
            [(chunk["id"], chunk["content"]) for _, chunk in block], _paper_metric(metric),
            model, target.get("table"), target.get("qualifier"), selected_row=selection,
            metric_context=metric_context,
        )
        if result:
            results.append(result)
    return results[0].evidence() if len(results) == 1 else {}


def _assessment(fields: list[ComparedField], metric: str, target: dict | None) -> dict:
    paper_result = next((field.paper for field in fields if field.key == "value"), Evidence())
    target_missing = bool(target and not (paper_result.value and paper_result.excerpt))
    assessment = assess_comparability(
        fields, require_version=bool(_VERSION_REQUEST.search(
            f"{metric} {(target or {}).get('qualifier', '')}",
        )),
        require_seed=bool(_SEED_REQUEST.search(
            f"{metric} {(target or {}).get('qualifier', '')}",
        )),
        target_missing=target_missing,
    )
    if target_missing:
        for reason in assessment["reasons"]:
            if reason["field"] == "value" and reason["kind"] == "missing":
                if target.get("table") and not target.get("model"):
                    reason["message"] = (
                        "已指定表号但缺少目标模型。请补充目标模型，或在复核页选择目标行。"
                    )
                else:
                    reason["message"] = (
                        "论文侧尚未核实唯一的目标结果。请检查指定表格中的行、指标列和限定条件。"
                    )
    return assessment


class ComparisonService:
    def __init__(
        self, uow_factory: Callable[[], ComparisonUnitOfWork], extractor: Extractor,
        chart_files: ChartFiles | None = None,
        *, extraction_timeout_seconds: float | None = None,
    ):
        self._uow = uow_factory
        self._extractor = extractor
        self._chart_files = chart_files
        self._extraction_timeout_seconds = extraction_timeout_seconds

    def list(self, user_id: int) -> list[dict]:
        with self._uow() as uow:
            return uow.comparisons.list(user_id)

    def get(self, user_id: int, comparison_id: int) -> dict:
        with self._uow() as uow:
            return self._with_chart_view(uow.comparisons.get(user_id, comparison_id))

    def evidence(self, user_id: int, comparison_id: int, side: str, key: str) -> dict:
        with self._uow() as uow:
            return uow.comparisons.evidence(user_id, comparison_id, side, key)

    def source_chunks(
        self, user_id: int, comparison_id: int, side: str, query: str | None,
    ) -> list[dict]:
        with self._uow() as uow:
            return uow.comparisons.source_chunks(user_id, comparison_id, side, query)

    async def create(
        self, user_id: int, paper_id: int, run_id: int, provider_id: int, metric: str,
        target: dict | None = None,
    ) -> dict:
        metric = metric.strip()
        if not metric or len(metric) > 120:
            raise ValueError("目标指标应包含 1 至 120 个字符")
        legacy = _LEGACY_TARGET.fullmatch(metric)
        if not target and legacy:
            target = {
                key: value.strip()
                for key in ("model", "table", "qualifier")
                if (value := legacy[key])
            }
        target = target or None
        started = time.monotonic()
        with self._uow() as uow:
            provider, paper, run = uow.comparisons.prepare(
                user_id, paper_id, run_id, provider_id, _paper_metric(metric), target,
            )
        logger.info(
            "UC08 retrieval paper_id=%s ranked_chunks=%s run_id=%s ranked_chunks=%s",
            paper_id, paper["ranked_chunk_ids"], run_id, run["ranked_chunk_ids"],
        )
        if target:
            paper["target"] = target
        anchored = _verified_fields(
            paper, _paper_evidence(metric, target, paper["chunks"]),
        ) if target else {}
        try:
            async with asyncio.timeout(self._extraction_timeout_seconds):
                if target:
                    run_fields = await _extract_side(
                        self._extractor, provider, run, _paper_metric(metric), "运行摘要",
                    )
                    paper_fields = anchored
                    logger.info(
                        "UC08 extraction mode=deterministic_paper model_calls=1 "
                        "paper_id=%s anchored=%s run_id=%s",
                        paper_id, sorted(anchored), run_id,
                    )
                else:
                    paper_fields, run_fields = await _extract_pair(
                        self._extractor, provider, paper, run, _paper_metric(metric),
                    )
                    paper_fields = _verified_fields(paper, paper_fields)
                    logger.info(
                        "UC08 extraction mode=both_sides model_calls=2 "
                        "paper_id=%s paper_fields=%s run_id=%s",
                        paper_id, sorted(paper_fields), run_id,
                    )
        except TimeoutError:
            raise ComparisonTimeout(
                "整理资料超过了当前配置的等待时间，请调整超时设置后重试。"
            ) from None
        fields = build_fields(paper_fields, _verified_fields(run, run_fields))
        assessment = _assessment(fields, metric, target)
        with self._uow() as uow:
            # Ownership and ready state may have changed during an upstream request.
            uow.comparisons.prepare(user_id, paper_id, run_id, provider_id, _paper_metric(metric))
            record = uow.comparisons.create(
                user_id, paper, run, provider_id, metric, field_dicts(fields), target, assessment,
            )
            uow.commit()
            logger.info(
                "UC08 assessment id=%s status=%s elapsed_ms=%d",
                record["id"], assessment["status"], round((time.monotonic() - started) * 1000),
            )
            return record

    def update(
        self, user_id: int, comparison_id: int, updates: list[dict], confirm: bool,
    ) -> dict:
        if not updates and not confirm:
            raise ValueError("没有提交复核操作")
        keys = [item["key"] for item in updates]
        if len(keys) != len(set(keys)):
            raise ValueError("同一项内容不能重复提交")
        with self._uow() as uow:
            record = uow.comparisons.get_for_update(user_id, comparison_id)
            if record["status"] == "confirmed":
                raise ComparisonConflict("已确认的核验记录不可再修改")
            fields = read_fields(record["fields"])
            previous_fields = {item.key: item for item in fields}
            by_key = {item.key: index for index, item in enumerate(fields)}
            target = record.get("target")
            selected_proof: dict[str, Evidence] = {}
            for item in updates:
                if item["key"] not in by_key:
                    raise ValueError("要修改的内容不存在")
                index = by_key[item["key"]]
                current = fields[index]

                def reviewed_evidence(
                    side: str, source: dict | None, previous: Evidence,
                ) -> Evidence | None:
                    if source is None:
                        return None
                    excerpt = source.get("excerpt")
                    chunk_id = source.get("chunk_id")
                    if (excerpt is None) != (chunk_id is None):
                        raise ValueError("原文摘录和文本片段必须同时提供")
                    if excerpt is None:
                        return Evidence(value=None, excerpt=None, chunk_id=None)
                    excerpt = excerpt.strip()
                    if not excerpt:
                        raise ValueError("原文摘录不能为空")
                    if excerpt != previous.excerpt or chunk_id != previous.chunk_id:
                        uow.comparisons.validate_source_reference(
                            user_id, comparison_id, side, chunk_id, excerpt,
                        )
                    return Evidence(value=None, excerpt=excerpt, chunk_id=chunk_id)

                reviewed = update_field(
                    fields[index], item["paper_value"], item["run_value"],
                    item["review_status"], item.get("note", ""),
                    paper_evidence=reviewed_evidence(
                        "paper", item.get("paper_source"), current.paper,
                    ),
                    run_evidence=reviewed_evidence(
                        "run", item.get("run_source"), current.run,
                    ),
                )
                if (
                    target and reviewed.paper != current.paper
                    and reviewed.paper.value and reviewed.paper.chunk_id is not None
                ):
                    chunks = uow.comparisons.paper_review_chunks(
                        user_id, comparison_id, reviewed.paper.chunk_id,
                    )
                    value = previous_fields.get("value")
                    row = reviewed.paper if reviewed.key == "value" else value.paper if value else None
                    proof = _paper_evidence(record["metric"], target, chunks, row)
                    if not _supports_reviewed_evidence(reviewed.paper, proof.get(reviewed.key)):
                        raise ValueError("所选原文无法证明该值属于目标实验。请选择对应行、表头或分组。")
                    if reviewed.key == "value":
                        selected_proof = proof
                fields[index] = reviewed
            if selected_proof:
                for field in fields:
                    if field.key not in keys:
                        field.paper = selected_proof.get(field.key, Evidence())
            if "value" in keys and "unit" not in keys and "unit" in by_key:
                prior_value = previous_fields["value"]
                value = fields[by_key["value"]]
                unit = fields[by_key["unit"]]
                if not selected_proof and prior_value.paper != value.paper:
                    unit.paper = _independent_unit(unit.paper, prior_value.paper)
                if prior_value.run != value.run:
                    unit.run = _independent_unit(unit.run, prior_value.run)
            # A reviewed value must obey the same metric/value dependency as extraction.
            fields = reconcile_fields(fields)
            changed_value_context = any(
                field.key in {"model", "metric", "unit", "training", "preprocessing"}
                and (field.paper, field.run) != (
                    previous_fields[field.key].paper, previous_fields[field.key].run,
                )
                for field in fields
            )
            for field in fields:
                prior = record["fields"][by_key[field.key]]
                if field.key not in keys and (
                    field.status != prior["status"]
                    or field.paper != Evidence(**prior["paper"])
                    or field.run != Evidence(**prior["run"])
                    or (field.key == "value" and changed_value_context)
                ):
                    field.review_status = "pending"
            if confirm:
                confirm_fields(fields)
            record = uow.comparisons.update(
                user_id, comparison_id, field_dicts(fields),
                "confirmed" if confirm else "pending",
                _assessment(fields, record["metric"], target),
            )
            uow.commit()
            return self._with_chart_view(record)

    def update_chart(
        self, user_id: int, comparison_id: int, chart: dict | None,
    ) -> dict:
        with self._uow() as uow:
            record = uow.comparisons.get_for_update(user_id, comparison_id)
            if record["status"] == "confirmed":
                raise ComparisonConflict("已确认的核验记录不可再修改")
            if chart:
                series = chart.get("series")
                if series:
                    validate_chart_series(series, record.get("comparability"), record["fields"])
                    validate_chart_paper_evidence(
                        series,
                        uow.comparisons.document_chunks(
                            user_id, comparison_id, "paper",
                        ),
                    )
                self._validate_chart_images(user_id, comparison_id, chart, uow)
            stored = (
                {key: chart[key] for key in ("images", "series") if key in chart}
                if chart else None
            )
            record = uow.comparisons.update_chart(user_id, comparison_id, stored)
            uow.commit()
            return self._with_chart_view(record)

    def render_paper_page(self, user_id: int, comparison_id: int, page_number: int) -> bytes:
        with self._uow() as uow:
            paper_path, _ = uow.comparisons.chart_document_paths(user_id, comparison_id)
        if paper_path is None:
            raise ComparisonNotFound("本次核验使用的论文已删除")
        return self._require_chart_files().render_pdf_page(paper_path, page_number)

    def upload_run_image(
        self, user_id: int, comparison_id: int, filename: str,
        content_type: str, data: bytes,
    ) -> dict:
        with self._uow() as uow:
            uow.comparisons.get(user_id, comparison_id)
        return self._require_chart_files().save_image(
            comparison_id, filename, content_type, data,
        )

    def read_run_image(
        self, user_id: int, comparison_id: int, stored_name: str | None = None,
    ) -> tuple[bytes, str]:
        with self._uow() as uow:
            record = uow.comparisons.get(user_id, comparison_id)
        chart = record.get("chart") or {}
        run_image = (chart.get("images") or {}).get("run") or {}
        stored_name = stored_name or str(run_image.get("stored_name") or "")
        if not stored_name:
            raise ComparisonNotFound("尚未保存运行侧图片")
        try:
            return self._require_chart_files().read_image(comparison_id, stored_name)
        except ValueError as error:
            raise ComparisonNotFound(str(error)) from error

    def parse_run_csv(
        self, user_id: int, comparison_id: int, filename: str, data: bytes,
    ) -> dict:
        with self._uow() as uow:
            uow.comparisons.get(user_id, comparison_id)
        clean = Path(filename.replace("\\", "/")).name[:255]
        if Path(clean).suffix.lower() != ".csv":
            raise ValueError("运行侧仅支持 CSV 文件")
        if not data or len(data) > 1024 * 1024:
            raise ValueError("CSV 文件必须小于 1 MB")
        try:
            text = data.decode("utf-8-sig")
        except UnicodeDecodeError as error:
            raise ValueError("CSV 必须使用 UTF-8 编码") from error
        try:
            reader = csv.DictReader(io.StringIO(text))
            if not reader.fieldnames:
                raise ValueError("CSV 缺少表头")
            columns = [name.strip() for name in reader.fieldnames]
            if any(not name for name in columns) or len(columns) != len(set(columns)):
                raise ValueError("CSV 表头为空或存在重复列名")
            rows = []
            for line, row in enumerate(reader, start=2):
                if len(rows) >= 500:
                    raise ValueError("CSV 最多支持 500 行数据")
                values = {
                    name.strip(): ("" if row.get(raw) is None else str(row.get(raw)).strip())
                    for name, raw in zip(columns, reader.fieldnames, strict=True)
                }
                if any(values.values()):
                    rows.append({"line": line, "values": values})
        except csv.Error as error:
            raise ValueError("CSV 格式无效") from error
        if not rows:
            raise ValueError("CSV 没有可用的数据行")
        return {"filename": clean, "columns": columns, "rows": rows}

    def extract_paper_rows(self, user_id: int, comparison_id: int) -> dict:
        from app.domain.paper_target import extract_table_rows

        with self._uow() as uow:
            record = uow.comparisons.get(user_id, comparison_id)
            chunks = uow.comparisons.document_chunks(user_id, comparison_id, "paper")
        target = record.get("target") or {}
        rows = extract_table_rows(
            [(chunk["id"], chunk["content"]) for chunk in chunks],
            record["metric"], target.get("table"), target.get("qualifier"),
        )
        return {
            "rows": rows,
            "warning": "" if rows else "未能从目标表可靠提取多行数据，请人工填写或选择原文。",
        }

    def _with_chart_view(self, record: dict) -> dict:
        record = {**record, "fields": field_dicts(read_fields(record["fields"]))}
        chart = record.get("chart")
        if not chart:
            return record
        result = {**record, "chart": {**chart}}
        series = chart.get("series")
        if series:
            result["chart"]["view"] = build_chart_view(
                series, record.get("comparability"), record.get("fields", []),
            )
        return result

    def _require_chart_files(self) -> ChartFiles:
        if self._chart_files is None:
            raise RuntimeError("chart file service is not configured")
        return self._chart_files

    def _validate_chart_images(
        self, user_id: int, comparison_id: int, chart: dict, uow: ComparisonUnitOfWork,
    ) -> None:
        images = chart.get("images") or {}
        paper_image = images.get("paper") or {}
        page_number = paper_image.get("page_number")
        if page_number is not None:
            paper_path, _ = uow.comparisons.chart_document_paths(user_id, comparison_id)
            if paper_path is None:
                raise ValueError("论文资料已删除，无法预览 PDF")
            self._require_chart_files().validate_pdf_page(paper_path, page_number)
        run_image = images.get("run") or {}
        stored_name = run_image.get("stored_name")
        if stored_name:
            self._require_chart_files().validate_saved_image(comparison_id, str(stored_name))


def _supports_reviewed_evidence(reviewed: Evidence, anchored: Evidence | None) -> bool:
    if not anchored or not reviewed.value or not reviewed.excerpt:
        return False
    if normalize_source_text(reviewed.value) != normalize_source_text(anchored.value):
        return False
    return (
        source_contains_excerpt(reviewed.excerpt, anchored.excerpt)
        and reviewed.chunk_id == anchored.chunk_id
    )


def _independent_unit(unit: Evidence, previous_value: Evidence) -> Evidence:
    snippet = normalize_source_text(unit.excerpt)
    if (snippet and unit.chunk_id == previous_value.chunk_id
            and snippet in normalize_source_text(previous_value.excerpt)):
        return Evidence()
    return unit

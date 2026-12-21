"""UC08 application use cases: candidate extraction, review and confirmation."""

from __future__ import annotations

import asyncio
import csv
import io
import logging
import re
import time
from collections.abc import Awaitable, Callable
from dataclasses import replace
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
    EvidenceMap,
    ExtraCondition,
    ExtraConditionCandidate,
    assess_comparability,
    build_extra_conditions,
    build_fields,
    confirm_fields,
    extra_condition_dicts,
    field_dicts,
    field_status,
    metric_compatibility_status,
    normalize_extra_key,
    normalize_source_text,
    read_extra_conditions,
    read_fields,
    reconcile_fields,
    source_contains_excerpt,
    update_extra_condition,
    update_field,
)
from app.domain.paper_target import (
    TABLE_ID_PATTERN,
    TABLE_PART_PATTERN,
    evidence_location,
    locate_paper_result,
    normalize_object_label,
    normalize_table_label,
    requested_dataset,
    table_tokens_match,
)
from app.domain.research import ProviderConfig

Extractor = Callable[[ProviderConfig, dict, str], Awaitable[dict[str, Evidence]]]
logger = logging.getLogger(__name__)

# Existing integrations can still send the documented single-string table target.
_LEGACY_TARGET = re.compile(
    r"^(?P<metric>.*?)\s*\(target model\s+(?P<model>[^;]+);\s*"
    rf"(?P<table>Table\s+{TABLE_ID_PATTERN}(?:\s*{TABLE_PART_PATTERN})?)"
    r"(?:,\s*(?P<qualifier>.*))?\)$",
    re.IGNORECASE,
)
_VERSION_REQUEST = re.compile(r"\b(?:version|release|ILSVRC[- ]?20\d\d)\b", re.IGNORECASE)
_SEED_REQUEST = re.compile(
    r"\b(?:same|identical|fixed)\s+(?:random\s+)?seed\b|同种子|相同随机种子|指定种子|复验",
    re.IGNORECASE,
)
_GAP_HINTS = {
    "dataset": re.compile(
        r"\b(?:dataset|imagenet|coco|cifar|voc|ade20k|jft)\b|数据集|数据",
        re.IGNORECASE,
    ),
    "split": re.compile(
        r"\b(?:split|validation|valid|val\d*|test(?:ing|-dev)?|train(?:ing)?\d*|partition)\b"
        r"|划分|验证集|测试集|训练集",
        re.IGNORECASE,
    ),
    "training": re.compile(
        r"\b(?:pre[- ]?train(?:ed|ing)?|fine[- ]?tun(?:e|ed|ing)?|"
        r"from scratch|trained|training)\b|预训练|微调|训练",
        re.IGNORECASE,
    ),
    "preprocessing": re.compile(
        r"\b(?:crop|crops|resolution|input\s+size|resize|patch|"
        r"224|288|384|512|640)\b|分辨率|裁剪",
        re.IGNORECASE,
    ),
    "unit": re.compile(
        r"%|\b(?:percent(?:age)?s?|fraction|pp)\b|百分",
        re.IGNORECASE,
    ),
}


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


def _verified_fields(
    source: dict, values: dict[str, Evidence], table_hint: str | None = None,
) -> EvidenceMap:
    chunks = {
        int(chunk["id"]): chunk for chunk in source.get("chunks", [])
    }
    source_chunks = source.get("chunks", [])
    verified = EvidenceMap()
    for key, evidence in values.items():
        if key not in FIELD_LABELS or evidence.chunk_id is None:
            continue
        chunk = chunks.get(int(evidence.chunk_id))
        if (
            chunk is None
            or not evidence.value
            or not evidence.excerpt
            or not source_contains_excerpt(str(chunk["content"]), evidence.excerpt)
            or (key == "value" and not _value_evidence_supported(evidence))
        ):
            continue
        chunk_document = chunk.get("document_id")
        if (
            evidence.document_id is not None
            and chunk_document is not None
            and int(evidence.document_id) != int(chunk_document)
        ):
            continue
        document_id = (
            int(evidence.document_id)
            if evidence.document_id is not None
            else int(chunk_document) if chunk_document is not None else None
        )
        location = {
            **{
                key: str(chunk[key])
                for key in ("filename", "role")
                if chunk.get(key)
            },
            **(
                {
                    key: value
                    for key, value in evidence_location(
                        source_chunks, evidence.chunk_id, table_hint,
                    ).items()
                    if key in {"table", "figure"}
                }
                if table_hint else {}
            ),
            **evidence.location,
        }
        verified[key] = replace(
            evidence,
            document_id=document_id,
            location=location,
        )

    extra_conditions: list[ExtraConditionCandidate] = []
    seen_extra: set[str] = set()
    candidates = getattr(values, "extra_conditions", [])
    for candidate in candidates:
        key = normalize_extra_key(candidate.key)
        evidence = candidate.evidence
        if (
            not key or key in FIELD_LABELS or key in seen_extra
            or evidence.chunk_id is None
        ):
            continue
        chunk = chunks.get(int(evidence.chunk_id))
        if (
            chunk is None
            or not evidence.value
            or not evidence.excerpt
            or not source_contains_excerpt(str(chunk["content"]), evidence.excerpt)
            or not _condition_value_supported(evidence)
        ):
            continue
        chunk_document = chunk.get("document_id")
        if (
            evidence.document_id is not None
            and chunk_document is not None
            and int(evidence.document_id) != int(chunk_document)
        ):
            continue
        document_id = (
            int(evidence.document_id)
            if evidence.document_id is not None
            else int(chunk_document) if chunk_document is not None else None
        )
        location = {
            **{
                key: str(chunk[key])
                for key in ("filename", "role")
                if chunk.get(key)
            },
            **(
                {
                    key: value
                    for key, value in evidence_location(
                        source_chunks, evidence.chunk_id, table_hint,
                    ).items()
                    if key in {"table", "figure"}
                }
                if table_hint else {}
            ),
            **evidence.location,
        }
        extra_conditions.append(ExtraConditionCandidate(
            key=key,
            label=(candidate.label or key).strip()[:80],
            evidence=replace(
                evidence,
                document_id=document_id,
                location=location,
                scope=(candidate.scope or evidence.scope).strip()[:300],
            ),
            scope=(candidate.scope or evidence.scope).strip()[:300],
        ))
        seen_extra.add(key)
    verified.extra_conditions = extra_conditions
    return verified


def _value_evidence_supported(evidence: Evidence) -> bool:
    """Require the reported numeric value to occur in its own excerpt."""
    value = normalize_source_text(evidence.value)
    excerpt = normalize_source_text(evidence.excerpt)
    if not value or not excerpt:
        return False
    value_numbers = set(re.findall(r"[+-]?\d+(?:\.\d+)?", value.replace(",", "")))
    excerpt_numbers = set(re.findall(r"[+-]?\d+(?:\.\d+)?", excerpt.replace(",", "")))
    return bool(value_numbers) and value_numbers <= excerpt_numbers


def _condition_value_supported(evidence: Evidence) -> bool:
    value = normalize_source_text(evidence.value)
    excerpt = normalize_source_text(evidence.excerpt)
    return bool(value and excerpt) and (
        value in excerpt or _value_evidence_supported(evidence)
    )


def _merge_verified(
    preferred: EvidenceMap, fallback: EvidenceMap,
) -> EvidenceMap:
    merged = EvidenceMap(fallback)
    merged.update(preferred)
    by_key: dict[str, ExtraConditionCandidate] = {}
    order: list[str] = []
    for candidate in [
        *preferred.extra_conditions, *fallback.extra_conditions,
    ]:
        if candidate.key in by_key:
            continue
        by_key[candidate.key] = candidate
        order.append(candidate.key)
    merged.extra_conditions = [by_key[key] for key in order]
    return merged


def _paper_metric(metric: str) -> str:
    legacy = _LEGACY_TARGET.fullmatch(metric)
    return legacy["metric"] if legacy else metric


def _target_scope(target: dict | None) -> str:
    if not target:
        return ""
    parts = [
        value for key in ("model", "table", "qualifier")
        if (value := str(target.get(key) or "").strip())
    ]
    return f"目标：{'；'.join(parts)}" if parts else ""


def _paper_evidence(
    metric: str, target: dict, chunks: list[dict], row: Evidence | None = None,
) -> EvidenceMap:
    selection = (row.chunk_id, row.excerpt) if row and row.chunk_id is not None and row.excerpt else None
    model = target.get("model")
    if not model and selection:
        match = re.match(r"[•*\s]*(\S+)", selection[1])
        model = match[1] if match else None
    grouped: dict[int | None, list[dict]] = {}
    for chunk in chunks:
        document_id = chunk.get("document_id")
        if (
            row and row.document_id is not None and document_id is not None
            and int(document_id) != int(row.document_id)
        ):
            continue
        grouped.setdefault(
            int(document_id) if document_id is not None else None, [],
        ).append(chunk)

    results: list[EvidenceMap] = []
    for document_chunks in grouped.values():
        metric_context = [
            (int(chunk["id"]), str(chunk["content"])) for chunk in document_chunks
        ]
        # Ranked fragments can have gaps. A caption across a gap cannot prove a row's table.
        blocks = groupby(
            enumerate(document_chunks),
            key=lambda pair: pair[1]["ordinal"] - pair[0],
        )
        for _, block in blocks:
            block_chunks = [chunk for _, chunk in block]
            result = locate_paper_result(
                [(int(chunk["id"]), str(chunk["content"])) for chunk in block_chunks],
                _paper_metric(metric), model, target.get("table"),
                target.get("qualifier"), selected_row=selection,
                metric_context=metric_context,
            )
            if result is None:
                continue
            by_id = {int(chunk["id"]): chunk for chunk in document_chunks}
            evidence_map = EvidenceMap()
            for key, evidence in result.evidence().items():
                chunk = by_id.get(int(evidence.chunk_id)) if evidence.chunk_id else None
                document_id = (
                    int(chunk["document_id"])
                    if chunk is not None and chunk.get("document_id") is not None
                    else None
                )
                location = {
                    **evidence_location(document_chunks, evidence.chunk_id),
                    **evidence.location,
                }
                verified_table = normalize_object_label(str(target.get("table") or ""))
                if verified_table and verified_table.startswith("table "):
                    location["table"] = verified_table
                evidence_map[key] = replace(
                    evidence,
                    document_id=document_id,
                    source_type="extracted",
                    scope=evidence.scope or _target_scope(target),
                    location=location,
                )
            results.append(evidence_map)
    return results[0] if len(results) == 1 else EvidenceMap()


def _assessment(
    fields: list[ComparedField], metric: str, target: dict | None,
    extra_conditions: list[ExtraCondition] | None = None,
) -> dict:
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
        extra_conditions=extra_conditions,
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


def _supplement_notice(paper: dict, fields: list[ComparedField]) -> str | None:
    if any(not item.get("primary", True) for item in paper.get("documents", [])):
        return None
    if all(field.paper.value for field in fields if field.key in {
        "value", "training", "preprocessing", "split",
    }):
        return None
    text = "\n".join(str(chunk.get("content") or "") for chunk in paper.get("chunks", []))
    reference = re.search(
        r"\b(?:see|refer to|reported in|shown in|provided in|details in|described in)\s+"
        r"(?:the\s+)?(?:appendix(?:\s+[A-Z0-9]+)?|supplementary(?:\s+material)?|supplemental(?:\s+material)?)\b",
        text, re.IGNORECASE,
    )
    if reference:
        return f"正文提及 {reference.group(0)}。部分实验依据尚未找到，请检查 PDF 后附章节，或添加独立补充资料。"
    return None


def _fill_legacy_document_ids(
    record: dict, fields: list[ComparedField], extras: list[ExtraCondition],
) -> None:
    primary = {
        "paper": record.get("paper_document_id"),
        "run": record.get("run_document_id"),
    }
    for item in [*fields, *extras]:
        for side in ("paper", "run"):
            evidence = getattr(item, side)
            if evidence.chunk_id is not None and evidence.document_id is None:
                evidence.document_id = int(primary[side])


def _needs_paper_gap_extraction(
    anchored: EvidenceMap, chunks: list[dict],
) -> bool:
    """Run paper-side extraction only when a missing core condition has candidates."""
    contents = [
        str(chunk.get("content") or "") for chunk in chunks
    ]
    for key, pattern in _GAP_HINTS.items():
        evidence = anchored.get(key)
        if evidence is not None and evidence.value and evidence.excerpt:
            continue
        if any(pattern.search(content) for content in contents):
            return True
    return False


def _infer_target(paper_fields: EvidenceMap) -> dict | None:
    model = paper_fields.get("model")
    value = paper_fields.get("value")
    table = ""
    if value is not None:
        raw_table = (value.location or {}).get("table", "")
        if raw_table.startswith("table "):
            table = f"Table {raw_table[6:].upper()}"
        elif raw_table:
            table = raw_table
    target = {
        "model": model.value if model and model.value else None,
        "table": table or None,
    }
    return {key: value for key, value in target.items() if value} or None


def _constraint_value_matches(
    requested: str, proposed: Evidence, key: str,
) -> bool:
    if key == "metric":
        return metric_compatibility_status(requested, proposed.value) != "mismatch"
    baseline = Evidence(requested, requested, 1)
    if field_status(baseline, proposed, key) != "mismatch":
        return True
    if key == "model":
        left = re.sub(r"[^a-z0-9]+", "", normalize_source_text(requested))
        right = re.sub(r"[^a-z0-9]+", "", normalize_source_text(proposed.value))
        if left and right and (left in right or right in left):
            return True
    return False


def _paper_candidate_matches_target(
    candidate: EvidenceMap, target: dict | None, metric: str,
) -> bool:
    """Reject a model proposal that clearly violates explicit target constraints."""
    if not target or not candidate:
        return True
    proposed_dataset = candidate.get("dataset")
    requested = requested_dataset(str(target.get("qualifier") or ""))
    if (
        requested and proposed_dataset and proposed_dataset.value
        and not _constraint_value_matches(requested, proposed_dataset, "dataset")
    ):
        return False
    proposed_model = candidate.get("model")
    requested_model = str(target.get("model") or "").strip()
    if (
        requested_model and proposed_model and proposed_model.value
        and not _constraint_value_matches(requested_model, proposed_model, "model")
    ):
        return False
    proposed_metric = candidate.get("metric")
    if (
        metric.strip() and proposed_metric and proposed_metric.value
        and not _constraint_value_matches(metric, proposed_metric, "metric")
    ):
        return False
    requested_table = str(target.get("table") or "").strip()
    value_evidence = candidate.get("value")
    if requested_table and value_evidence is not None:
        location = value_evidence.location or {}
        table = str(location.get("table") or "").strip()
        if not table or not table_tokens_match(table, requested_table):
            return False
        if location.get("figure"):
            return False
    return True


def _filter_gap_candidate(
    candidate: EvidenceMap, target: dict | None, metric: str,
    anchored: EvidenceMap,
) -> EvidenceMap:
    """Keep gap fields only when their non-anchored scope does not contradict the target."""
    if not target:
        return candidate
    gap = EvidenceMap({
        key: evidence for key, evidence in candidate.items()
        if key not in anchored
    })
    if not _paper_candidate_matches_target(gap, target, metric):
        return EvidenceMap()
    if _paper_candidate_matches_target(candidate, target, metric):
        gap.extra_conditions = list(candidate.extra_conditions)
    return gap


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

    def evidence(
        self, user_id: int, comparison_id: int, side: str, key: str,
        document_id: int | None = None,
    ) -> dict:
        with self._uow() as uow:
            return uow.comparisons.evidence(
                user_id, comparison_id, side, key, document_id,
            )

    def source_chunks(
        self, user_id: int, comparison_id: int, side: str, query: str | None,
        document_id: int | None = None,
    ) -> list[dict]:
        with self._uow() as uow:
            return uow.comparisons.source_chunks(
                user_id, comparison_id, side, query, document_id,
            )

    @staticmethod
    def _material_ids(record: dict, side: str) -> list[int]:
        return [
            int(item["document_id"])
            for item in (record.get("materials") or [])
            if item.get("side") == side and item.get("document_id") is not None
        ]

    @staticmethod
    def _source_materials(paper: dict, run: dict) -> list[dict]:
        materials: list[dict] = []
        for side, source in (("paper", paper), ("run", run)):
            for document in source.get("documents", []):
                if document.get("primary"):
                    continue
                document_id = document.get("document_id", document.get("id"))
                if document_id is None:
                    continue
                materials.append({
                    "document_id": int(document_id),
                    "filename": str(document.get("filename") or ""),
                    "side": side,
                    "role": str(document.get("role") or "supplement"),
                })
        return materials

    async def create(
        self, user_id: int, paper_id: int, run_id: int, provider_id: int, metric: str,
        target: dict | None = None,
        *, paper_document_ids: tuple[int, ...] | list[int] | None = None,
        run_document_ids: tuple[int, ...] | list[int] | None = None,
        goal: str | None = None,
    ) -> dict:
        metric = metric.strip()
        if not metric or len(metric) > 120:
            raise ValueError("目标指标应包含 1 至 120 个字符")
        # When the caller supplied an explicit target, keep the metric that was
        # validated by the direct probe; a natural-language goal only guides auto mode.
        extraction_metric = metric if target else ((goal or "").strip() or metric)
        if len(extraction_metric) > 120:
            raise ValueError("目标描述不能超过 120 个字符")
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
                user_id, paper_id, run_id, provider_id, _paper_metric(extraction_metric),
                target, paper_document_ids, run_document_ids,
            )
        materials = self._source_materials(paper, run)
        logger.info(
            "UC08 retrieval paper_id=%s ranked_chunks=%s run_id=%s ranked_chunks=%s materials=%d",
            paper_id, paper["ranked_chunk_ids"], run_id, run["ranked_chunk_ids"],
            len(materials),
        )
        if target:
            paper["target"] = target
        anchored = _verified_fields(
            paper, _paper_evidence(extraction_metric, target, paper["chunks"]),
            (target or {}).get("table"),
        ) if target else {}
        run_verified: EvidenceMap
        try:
            async with asyncio.timeout(self._extraction_timeout_seconds):
                if not target and metric == "核对实验条件与主要结果" and not goal:
                    run_raw = await _extract_side(
                        self._extractor, provider, run, extraction_metric, "运行摘要",
                    )
                    run_verified = _verified_fields(run, run_raw)
                    model_hint = run_verified.get("model")
                    metric_hint = run_verified.get("metric")
                    if model_hint and model_hint.value:
                        target = {"model": model_hint.value[:100]}
                    if metric_hint and metric_hint.value:
                        extraction_metric = metric_hint.value[:120]
                        metric = extraction_metric
                    with self._uow() as uow:
                        _, paper, _ = uow.comparisons.prepare(
                            user_id, paper_id, run_id, provider_id, extraction_metric,
                            target, paper_document_ids, run_document_ids,
                        )
                    if target:
                        paper["target"] = target
                    anchored = _verified_fields(
                        paper, _paper_evidence(extraction_metric, target, paper["chunks"]),
                    ) if target else EvidenceMap()
                    paper_fields = anchored
                    if not anchored.get("value") or _needs_paper_gap_extraction(anchored, paper["chunks"]):
                        paper_raw = await _extract_side(
                            self._extractor, provider, paper, extraction_metric, "论文",
                        )
                        candidate = _verified_fields(paper, paper_raw)
                        if anchored.get("value"):
                            candidate = _filter_gap_candidate(candidate, target, extraction_metric, anchored)
                        elif target and not _paper_candidate_matches_target(candidate, target, extraction_metric):
                            candidate = EvidenceMap()
                        paper_fields = _merge_verified(anchored, candidate)
                    inferred = _infer_target(paper_fields)
                    if anchored.get("value") and not (inferred or {}).get("table"):
                        labels = {
                            evidence.location["table"] for evidence in anchored.values()
                            if evidence.location.get("table")
                        }
                        if len(labels) == 1:
                            inferred = {**(inferred or {}), "table": next(iter(labels))}
                    if inferred:
                        target = {**inferred, **(target or {})}
                elif target and anchored.get("value") and anchored["value"].value:
                    if _needs_paper_gap_extraction(anchored, paper["chunks"]):
                        paper_raw, run_raw = await _extract_pair(
                            self._extractor, provider, paper, run,
                            _paper_metric(extraction_metric),
                        )
                        paper_candidate = _verified_fields(
                            paper, paper_raw, target.get("table"),
                        )
                        paper_candidate = _filter_gap_candidate(
                            paper_candidate, target, extraction_metric, anchored,
                        )
                        paper_fields = _merge_verified(
                            anchored, paper_candidate,
                        )
                        run_verified = _verified_fields(run, run_raw)
                        logger.info(
                            "UC08 extraction mode=deterministic_paper_with_gap_extraction "
                            "model_calls=2 paper_id=%s anchored=%s run_id=%s",
                            paper_id, sorted(anchored), run_id,
                        )
                    else:
                        run_fields = await _extract_side(
                            self._extractor, provider, run,
                            _paper_metric(extraction_metric), "运行摘要",
                        )
                        paper_fields = anchored
                        run_verified = _verified_fields(run, run_fields)
                        logger.info(
                            "UC08 extraction mode=deterministic_paper model_calls=1 "
                            "paper_id=%s anchored=%s run_id=%s",
                            paper_id, sorted(anchored), run_id,
                        )
                else:
                    paper_raw, run_raw = await _extract_pair(
                        self._extractor, provider, paper, run,
                        _paper_metric(extraction_metric),
                    )
                    paper_candidate = _verified_fields(
                        paper, paper_raw, (target or {}).get("table"),
                    )
                    if target and not _paper_candidate_matches_target(
                        paper_candidate, target, extraction_metric,
                    ):
                        paper_candidate = EvidenceMap()
                    paper_fields = paper_candidate
                    if target:
                        paper_fields = _merge_verified(anchored, paper_fields)
                    run_verified = _verified_fields(run, run_raw)
                    logger.info(
                        "UC08 extraction mode=both_sides model_calls=2 "
                        "paper_id=%s paper_fields=%s run_id=%s",
                        paper_id, sorted(paper_fields), run_id,
                    )
        except TimeoutError:
            raise ComparisonTimeout(
                "整理资料超过了当前配置的等待时间，请调整超时设置后重试。"
            ) from None
        if target is None:
            target = _infer_target(paper_fields)
        fields = build_fields(paper_fields, run_verified)
        extra_conditions = build_extra_conditions(paper_fields, run_verified)
        assessment = _assessment(fields, extraction_metric, target, extra_conditions)
        notice = _supplement_notice(paper, fields)
        if notice:
            assessment["material_notice"] = notice
        with self._uow() as uow:
            # Ownership and ready state may have changed during an upstream request.
            _, checked_paper, checked_run = uow.comparisons.prepare(
                user_id, paper_id, run_id, provider_id, _paper_metric(extraction_metric),
                target, paper_document_ids, run_document_ids,
            )
            current_materials = uow.comparisons.materials(
                user_id, paper_id, run_id, paper_document_ids, run_document_ids,
            )
            record = uow.comparisons.create(
                user_id, checked_paper, checked_run, provider_id, metric,
                field_dicts(fields), target, assessment,
                current_materials, extra_condition_dicts(extra_conditions),
            )
            uow.commit()
            logger.info(
                "UC08 assessment id=%s status=%s elapsed_ms=%d",
                record["id"], assessment["status"], round((time.monotonic() - started) * 1000),
            )
            return self._with_chart_view(record)

    def update(
        self, user_id: int, comparison_id: int, updates: list[dict], confirm: bool,
        *, expected_revision: int | None = None,
        extra_updates: list[dict] | None = None,
        paper_document_ids: list[int] | None = None,
        run_document_ids: list[int] | None = None,
    ) -> dict:
        updates = list(updates or [])
        extra_updates = list(extra_updates or [])
        keys = [item["key"] for item in updates]
        if len(keys) != len(set(keys)):
            raise ValueError("同一项内容不能重复提交")
        extra_keys = [str(item.get("key") or "") for item in extra_updates]
        if len(extra_keys) != len(set(extra_keys)):
            raise ValueError("同一项任务条件不能重复提交")
        with self._uow() as uow:
            record = uow.comparisons.get_for_update(user_id, comparison_id)
            current_revision = int(record.get("revision") or 1)
            if expected_revision is not None and current_revision != expected_revision:
                raise ComparisonConflict(
                    f"核验记录已更新（当前版本 {current_revision}），请刷新后重试"
                )
            if record["status"] == "confirmed":
                raise ComparisonConflict("已确认的核验记录不可再修改")

            current_materials = [dict(item) for item in (record.get("materials") or [])]
            current_paper_extra = self._material_ids(record, "paper")
            current_run_extra = self._material_ids(record, "run")
            materials = current_materials
            materials_changed = False
            if paper_document_ids is not None or run_document_ids is not None:
                next_paper = (
                    list(paper_document_ids)
                    if paper_document_ids is not None else current_paper_extra
                )
                next_run = (
                    list(run_document_ids)
                    if run_document_ids is not None else current_run_extra
                )
                materials = uow.comparisons.materials(
                    user_id, int(record["paper_document_id"]),
                    int(record["run_document_id"]), next_paper, next_run,
                )
                old_pairs = sorted(
                    (item.get("side"), int(item.get("document_id")))
                    for item in current_materials
                )
                new_pairs = sorted(
                    (item.get("side"), int(item.get("document_id")))
                    for item in materials
                )
                materials_changed = new_pairs != old_pairs
                if materials_changed:
                    uow.comparisons.set_materials(user_id, comparison_id, materials)
            if not updates and not extra_updates and not confirm and not materials_changed:
                raise ValueError("没有提交复核操作")

            fields = read_fields(record["fields"])
            extras = read_extra_conditions(record.get("extra_conditions"))
            _fill_legacy_document_ids(record, fields, extras)
            previous_fields = {item.key: item for item in fields}
            previous_extras = {item.key: item for item in extras}
            by_key = {item.key: index for index, item in enumerate(fields)}
            target = record.get("target")
            selected_proof: EvidenceMap | None = None

            def reviewed_evidence(
                side: str, source: dict | None, previous: Evidence,
            ) -> Evidence | None:
                if source is None:
                    return None
                if not any(
                    key in source for key in ("excerpt", "chunk_id", "document_id")
                ):
                    return None
                fallback_document = (
                    int(record["paper_document_id"])
                    if side == "paper" else int(record["run_document_id"])
                )
                excerpt = source.get("excerpt", previous.excerpt)
                chunk_id = source.get("chunk_id", previous.chunk_id)
                if excerpt is None and chunk_id is None:
                    return Evidence(
                        value=None, excerpt=None, chunk_id=None, document_id=None,
                        source_type="manual",
                    )
                if (excerpt is None) != (chunk_id is None):
                    raise ValueError("原文摘录和文本片段必须同时提供或同时清除")
                excerpt = str(excerpt).strip()
                if not excerpt:
                    raise ValueError("原文摘录不能为空")
                document_id = (
                    source.get("document_id")
                    if "document_id" in source and source.get("document_id") is not None
                    else previous.document_id or fallback_document
                )
                same_source = (
                    excerpt == previous.excerpt
                    and int(chunk_id) == previous.chunk_id
                    and int(document_id) == int(previous.document_id or fallback_document)
                )
                if same_source:
                    return replace(previous, document_id=int(document_id))
                resolved_document = uow.comparisons.validate_source_reference(
                    user_id, comparison_id, side, int(chunk_id), excerpt, int(document_id),
                )
                chunks = uow.comparisons.document_chunks(
                    user_id, comparison_id, side, resolved_document,
                )
                return Evidence(
                    value=None,
                    excerpt=excerpt,
                    chunk_id=int(chunk_id),
                    document_id=resolved_document,
                    source_type="manual",
                    location=evidence_location(chunks, int(chunk_id)),
                )

            for item in updates:
                if item["key"] not in by_key:
                    raise ValueError("要修改的内容不存在")
                index = by_key[item["key"]]
                current = fields[index]
                paper_value = item.get("paper_value", current.paper.value)
                run_value = item.get("run_value", current.run.value)
                note = item.get("note", current.note)
                note = "" if note is None else str(note)
                requested_review = item.get("review_status")
                if requested_review is not None and requested_review not in {
                    "pending", "confirmed", "unresolved",
                }:
                    raise ValueError("复核状态无效")
                reviewed = update_field(
                    current, paper_value, run_value,
                    requested_review or current.review_status, note,
                    paper_evidence=reviewed_evidence(
                        "paper", item.get("paper_source"), current.paper,
                    ),
                    run_evidence=reviewed_evidence(
                        "run", item.get("run_source"), current.run,
                    ),
                    replace_values=True,
                )
                evidence_changed = (
                    reviewed.paper.value != current.paper.value
                    or reviewed.run.value != current.run.value
                    or reviewed.paper.excerpt != current.paper.excerpt
                    or reviewed.run.excerpt != current.run.excerpt
                    or reviewed.paper.chunk_id != current.paper.chunk_id
                    or reviewed.run.chunk_id != current.run.chunk_id
                    or reviewed.paper.document_id != current.paper.document_id
                    or reviewed.run.document_id != current.run.document_id
                    or reviewed.note != current.note
                )
                if requested_review is None and evidence_changed:
                    reviewed.review_status = "pending"
                if (
                    target and reviewed.paper != current.paper
                    and reviewed.paper.value and reviewed.paper.chunk_id is not None
                    and reviewed.key in {"value", "model", "metric", "unit"}
                ):
                    chunks = uow.comparisons.document_chunks(
                        user_id, comparison_id, "paper",
                    )
                    value = previous_fields.get("value")
                    row = (
                        reviewed.paper if reviewed.key == "value"
                        else value.paper if value else None
                    )
                    proof = _paper_evidence(
                        record["metric"], target, chunks, row,
                    )
                    if not _supports_reviewed_evidence(
                        reviewed.paper, proof.get(reviewed.key),
                    ):
                        raise ValueError(
                            "所选原文无法证明该值属于目标实验。"
                            "请选择对应行、表头或分组。"
                        )
                    if reviewed.key == "value":
                        selected_proof = proof
                fields[index] = reviewed
            if selected_proof:
                old_value = previous_fields.get("value")
                for field in fields:
                    if field.key in keys or field.key == "value":
                        continue
                    proof = selected_proof.get(field.key)
                    if proof is not None:
                        field.paper = proof
                    elif old_value and field.paper.chunk_id == old_value.paper.chunk_id:
                        field.paper = Evidence()
            if "value" in keys and "unit" not in keys and "unit" in by_key:
                prior_value = previous_fields["value"]
                value = fields[by_key["value"]]
                unit = fields[by_key["unit"]]
                if not selected_proof and prior_value.paper != value.paper:
                    unit.paper = _independent_unit(unit.paper, prior_value.paper)
                if prior_value.run != value.run:
                    unit.run = _independent_unit(unit.run, prior_value.run)

            for item in extra_updates:
                key = normalize_extra_key(str(item.get("key") or ""))
                if not key:
                    raise ValueError("任务条件键无效")
                current = previous_extras.get(key)
                if current is None:
                    label = str(item.get("label") or "").strip()
                    if not label:
                        raise ValueError("新增任务条件需要名称")
                    current = ExtraCondition(
                        key=key, label=label,
                        paper=Evidence(), run=Evidence(),
                        status="unknown", review_status="pending",
                    )
                paper_value = item.get("paper_value", current.paper.value)
                run_value = item.get("run_value", current.run.value)
                note = item.get("note", current.note)
                note = "" if note is None else str(note)
                requested_review = item.get("review_status")
                if requested_review is not None and requested_review not in {
                    "pending", "confirmed", "unresolved",
                }:
                    raise ValueError("复核状态无效")
                updated_extra = update_extra_condition(
                    current, paper_value, run_value,
                    requested_review or current.review_status, note,
                    paper_evidence=reviewed_evidence(
                        "paper", item.get("paper_source"), current.paper,
                    ),
                    run_evidence=reviewed_evidence(
                        "run", item.get("run_source"), current.run,
                    ),
                    label=(
                        item.get("label") if "label" in item and item.get("label") is not None
                        else current.label
                    ),
                    scope=(
                        item.get("scope") if "scope" in item and item.get("scope") is not None
                        else current.scope
                    ),
                    replace_values=True,
                )
                changed = updated_extra.paper != current.paper or updated_extra.run != current.run
                if requested_review is None and changed:
                    updated_extra.review_status = "pending"
                index = next(
                    (i for i, extra in enumerate(extras) if extra.key == key), None,
                )
                if index is None:
                    extras.append(updated_extra)
                else:
                    extras[index] = updated_extra
            previous_extras = {item.key: item for item in extras}
            for item in extras:
                item.status = field_status(item.paper, item.run, item.key)

            if materials_changed and target:
                source = uow.comparisons.source_for_record(
                    user_id, comparison_id, "paper",
                )
                candidates = _verified_fields(
                    source, _paper_evidence(record["metric"], target, source["chunks"]),
                    target.get("table"),
                )
                for field in fields:
                    if field.key in keys:
                        continue
                    candidate = candidates.get(field.key)
                    previous = previous_fields[field.key]
                    if (
                        candidate is not None
                        and field.review_status == "pending"
                        and (not field.paper.value or previous.status == "unknown")
                    ):
                        field.paper = candidate

            fields = reconcile_fields(fields)
            changed_value_context = any(
                field.key in {"model", "metric", "unit", "training", "preprocessing"}
                and (field.paper, field.run) != (
                    previous_fields[field.key].paper, previous_fields[field.key].run,
                )
                for field in fields
            )
            for field in fields:
                if field.key not in keys and (
                    field.status != previous_fields[field.key].status
                    or field.paper != previous_fields[field.key].paper
                    or field.run != previous_fields[field.key].run
                    or (field.key == "value" and changed_value_context)
                ):
                    field.review_status = "pending"
            if confirm:
                confirm_fields(fields)
            assessment = _assessment(
                fields, record["metric"], target, extras,
            )
            if not any(item.get("side") == "paper" for item in materials):
                notice = (record.get("comparability") or {}).get("material_notice")
                if notice and any(not field.paper.value for field in fields if field.key in {
                    "value", "training", "preprocessing", "split",
                }):
                    assessment["material_notice"] = notice
            record = uow.comparisons.update(
                user_id, comparison_id, field_dicts(fields),
                "confirmed" if confirm else "pending",
                assessment,
                materials=materials if materials_changed else None,
                extra_conditions=extra_condition_dicts(extras),
                expected_revision=expected_revision,
            )
            uow.commit()
            return self._with_chart_view(record)

    def update_chart(
        self, user_id: int, comparison_id: int, chart: dict | None,
        *, expected_revision: int | None = None,
    ) -> dict:
        with self._uow() as uow:
            record = uow.comparisons.get_for_update(user_id, comparison_id)
            current_revision = int(record.get("revision") or 1)
            if expected_revision is not None and current_revision != expected_revision:
                raise ComparisonConflict(
                    f"核验记录已更新（当前版本 {current_revision}），请刷新后重试"
                )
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
                paper_image = (chart.get("images") or {}).get("paper") or {}
                figure_label = str(paper_image.get("figure_label") or "").strip()
                if figure_label:
                    normalized = normalize_object_label(figure_label)
                    if normalized:
                        paper_image["figure_label"] = normalized
                self._validate_chart_images(user_id, comparison_id, chart, uow)
            stored = (
                {key: chart[key] for key in ("images", "series") if key in chart}
                if chart else None
            )
            record = uow.comparisons.update_chart(
                user_id, comparison_id, stored, expected_revision,
            )
            uow.commit()
            return self._with_chart_view(record)

    def render_paper_page(
        self, user_id: int, comparison_id: int, page_number: int,
        document_id: int | None = None,
    ) -> bytes:
        with self._uow() as uow:
            paper_path = uow.comparisons.paper_document_path(
                user_id, comparison_id, document_id,
            )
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

    def extract_paper_rows(
        self, user_id: int, comparison_id: int,
        document_id: int | None = None, table: str | None = None,
    ) -> dict:
        from app.domain.paper_target import extract_table_rows

        with self._uow() as uow:
            record = uow.comparisons.get(user_id, comparison_id)
            chunks = uow.comparisons.document_chunks(
                user_id, comparison_id, "paper", document_id,
            )
        target = record.get("target") or {}
        selected_table = table or target.get("table")
        selected_table_label = (
            normalize_table_label(selected_table) or str(selected_table or "")
        )
        grouped: dict[int | None, list[dict]] = {}
        for chunk in chunks:
            grouped.setdefault(chunk.get("document_id"), []).append(chunk)
        rows: list[dict] = []
        for selected_document_id, document_chunks in grouped.items():
            extracted = extract_table_rows(
                [
                    (int(chunk["id"]), str(chunk["content"]))
                    for chunk in document_chunks
                ],
                record["metric"], selected_table, target.get("qualifier"),
            )
            for row in extracted:
                rows.append({
                    **row,
                    "document_id": selected_document_id,
                    "table": selected_table_label,
                })
        return {
            "rows": rows,
            "warning": "" if rows else "未能从目标表可靠提取多行数据，请人工填写或选择原文。",
        }

    def _with_chart_view(self, record: dict) -> dict:
        fields = read_fields(record.get("fields") or [])
        extras = read_extra_conditions(record.get("extra_conditions"))
        normalized_record = {
            **record,
            "revision": int(record.get("revision") or 1),
            "materials": [dict(item) for item in (record.get("materials") or [])],
        }
        _fill_legacy_document_ids(normalized_record, fields, extras)
        normalized_record["fields"] = field_dicts(fields)
        normalized_record["extra_conditions"] = extra_condition_dicts(extras)
        normalized_record["paper_document_ids"] = [
            int(item["document_id"])
            for item in normalized_record["materials"]
            if item.get("side") == "paper" and item.get("document_id") is not None
        ]
        normalized_record["run_document_ids"] = [
            int(item["document_id"])
            for item in normalized_record["materials"]
            if item.get("side") == "run" and item.get("document_id") is not None
        ]
        record = normalized_record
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
        document_id = paper_image.get("document_id")
        if page_number is not None or document_id is not None:
            paper_path = uow.comparisons.paper_document_path(
                user_id, comparison_id, document_id,
            )
        if page_number is not None:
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

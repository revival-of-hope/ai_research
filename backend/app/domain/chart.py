"""Pure rules for paired chart data and comparison overlays."""

from __future__ import annotations

import math
import re
import unicodedata
from decimal import Decimal, InvalidOperation
from typing import Any

from app.domain.comparison import normalize_source_text, source_contains_excerpt


def normalize_chart_key(value: str | None) -> str:
    text = unicodedata.normalize("NFKC", value or "").casefold()
    text = re.sub(r"\s*/\s*", "/", text)
    text = re.sub(r"\s*-\s*", "-", text)
    text = re.sub(r"[_]+", "-", text)
    return " ".join(text.split())


def parse_number(value: str | None) -> float | None:
    text = (value or "").strip().replace(",", "")
    if not text:
        return None
    match = re.fullmatch(r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?", text, re.IGNORECASE)
    if match is None:
        raise ValueError(f"数值格式无效：{value}")
    number = float(text.rstrip("%"))
    if not math.isfinite(number):
        raise ValueError(f"数值必须是有限值：{value}")
    return number


def normalize_unit(value: str | None) -> str:
    text = normalize_source_text(value)
    if "%" in text or re.search(r"\bpercent(?:age)?s?\b", text):
        return "percent"
    return text


def _decimal_from_raw(raw: str, fallback: float | None) -> tuple[Decimal | None, int]:
    text = (raw or "").replace("%", "").strip()
    match = re.search(r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?", text)
    if match is not None:
        try:
            number = Decimal(match.group(0))
            if number.is_finite():
                precision = (
                    len(match.group(0).split(".", 1)[1].split("e", 1)[0])
                    if "." in match.group(0) else 0
                )
                return number, precision
        except InvalidOperation:
            pass
    if fallback is not None and math.isfinite(fallback):
        return Decimal(str(fallback)), 3
    return None, 0


def _delta_text(paper_raw: str, run_raw: str, paper: float | None, run: float | None) -> str:
    left, left_precision = _decimal_from_raw(paper_raw, paper)
    right, right_precision = _decimal_from_raw(run_raw, run)
    if left is None or right is None:
        return ""
    precision = max(left_precision, right_precision)
    difference = right - left
    return f"{'+' if difference > 0 else ''}{difference:.{precision}f}"


def _statuses(fields: list[Any]) -> dict[str, str]:
    result: dict[str, str] = {}
    for field in fields:
        if isinstance(field, dict):
            result[str(field.get("key"))] = str(field.get("status", "unknown"))
        else:
            result[str(field.key)] = str(field.status)
    return result


def _number_tokens(value: str | None) -> set[float]:
    return {
        float(token)
        for token in re.findall(r"[+-]?\d+(?:\.\d+)?", (value or "").replace(",", ""))
    }


def _value_in_excerpt(value: str | None, excerpt: str | None) -> bool:
    numbers = _number_tokens(value)
    return bool(numbers) and numbers <= _number_tokens(excerpt)


_RESOLUTION_KEY = re.compile(
    r"(?:img|image|input|eval|evaluation|preproc|preprocessing|resolution|size)",
    re.IGNORECASE,
)
_RESOLUTION_VALUE = re.compile(r"\b(\d{2,4})\s*[x×]\s*(\d{2,4})\b", re.IGNORECASE)
_FLATTENED_RESOLUTION = re.compile(r"\b(\d{2,4})\s*2\b", re.IGNORECASE)
_SINGLE_RESOLUTION = re.compile(r"\b(\d{2,4})\b")


def _resolution(value: str | None) -> tuple[int, int] | None:
    text = normalize_source_text(value)
    if not text:
        return None
    if match := _RESOLUTION_VALUE.search(text):
        return int(match[1]), int(match[2])
    if match := _FLATTENED_RESOLUTION.search(text):
        number = int(match[1])
        return number, number
    if match := _SINGLE_RESOLUTION.fullmatch(text):
        number = int(match[1])
        return number, number
    return None


def _row_resolution(row: dict) -> tuple[int, int] | None:
    raw_row = row.get("raw_row") or {}
    for key, value in raw_row.items():
        if _RESOLUTION_KEY.search(str(key)) and (resolution := _resolution(str(value))):
            return resolution
    return None


def _paper_resolution(fields: list[Any]) -> tuple[int, int] | None:
    field = next((item for item in fields if (
        item.get("key") if isinstance(item, dict) else getattr(item, "key", None)
    ) == "preprocessing"), None)
    if field is None:
        return None
    paper = field.get("paper") if isinstance(field, dict) else getattr(field, "paper", None)
    value = paper.get("value") if isinstance(paper, dict) else getattr(paper, "value", None)
    return _resolution(value)


def _validate_borrowed_macs(series: dict, fields: list[Any]) -> None:
    paper_resolution = _paper_resolution(fields)
    if paper_resolution is None:
        raise ValueError("论文分辨率尚未确认，不能借用论文 MACs")
    run_rows = series.get("run", {}).get("rows", [])
    if not run_rows:
        raise ValueError("运行 CSV 没有可核实的分辨率")
    for row in run_rows:
        run_resolution = _row_resolution(row)
        if run_resolution is None:
            raise ValueError("运行 CSV 缺少分辨率，不能借用论文 MACs")
        if run_resolution != paper_resolution:
            raise ValueError("运行 CSV 的分辨率与论文目标表不一致，不能借用论文 MACs")


def validate_chart_paper_evidence(series: dict, chunks: list[dict]) -> None:
    """Validate every row that still claims to be automatically extracted."""
    by_id = {int(chunk["id"]): chunk for chunk in chunks}
    document_ids = {
        int(row["document_id"])
        for row in series.get("paper", {}).get("rows", [])
        if row.get("source_type") == "auto" and row.get("document_id") is not None
    }
    if len(document_ids) > 1:
        raise ValueError("自动提取的论文图表数据必须来自同一份资料")
    for row in series.get("paper", {}).get("rows", []):
        if row.get("source_type") != "auto":
            continue
        chunk_id = row.get("chunk_id")
        excerpt = row.get("source_excerpt")
        chunk = by_id.get(chunk_id) if chunk_id is not None else None
        if chunk is None or not excerpt:
            raise ValueError("自动提取的论文数据缺少可核实的原文")
        row_document_id = row.get("document_id")
        chunk_document_id = chunk.get("document_id")
        if (
            row_document_id is not None
            and chunk_document_id is not None
            and int(row_document_id) != int(chunk_document_id)
        ):
            raise ValueError("自动提取的论文依据指向了错误的资料")
        if not source_contains_excerpt(str(chunk["content"]), excerpt):
            raise ValueError("自动提取的论文摘录不在原文中")
        raw_value = row.get("raw_value") or row.get("value")
        if not _value_in_excerpt(str(raw_value) if raw_value is not None else None, excerpt):
            raise ValueError("自动提取的论文数值与原文摘录不一致")
        model = normalize_source_text(row.get("model"))
        if model and model not in normalize_source_text(excerpt):
            raise ValueError("自动提取的论文模型与原文摘录不一致")
        x = row.get("x")
        if x is not None and not _value_in_excerpt(str(x), excerpt):
            raise ValueError("自动提取的论文横坐标与原文摘录不一致")


def validate_chart_series(series: dict, comparability: dict | None, fields: list[Any]) -> None:
    paper_rows = series.get("paper", {}).get("rows", [])
    run_rows = series.get("run", {}).get("rows", [])
    if not paper_rows or not run_rows:
        raise ValueError("结构化重绘至少需要一条论文数据和一条 CSV 数据")
    for label, rows in (("论文表格", paper_rows), ("CSV", run_rows)):
        seen: set[str] = set()
        duplicates: list[str] = []
        for row in rows:
            key = normalize_chart_key(row.get("model"))
            if not key:
                raise ValueError(f"{label}中的配对键不能为空")
            if key in seen and row.get("model") not in duplicates:
                duplicates.append(str(row.get("model")))
            seen.add(key)
            raw_value = str(row.get("raw_value") or "").strip()
            if raw_value and row.get("value") is None:
                raise ValueError(f"{label}存在无法解析的数值：{raw_value}")
        if duplicates:
            raise ValueError(f"{label}的配对键重复，请先消歧：{', '.join(duplicates)}")
        if not any(row.get("value") is not None for row in rows):
            raise ValueError(f"{label}没有可用的数值")
    if series.get("axis_mode") == "macs_g" and series.get("borrow_paper_macs"):
        if _statuses(fields).get("preprocessing") == "mismatch":
            raise ValueError("论文与运行数据的评估分辨率存在冲突，不能借用论文 MACs 作为共同坐标")
        if _statuses(fields).get("preprocessing") == "unknown":
            raise ValueError("评估分辨率尚未确认，不能借用论文 MACs 作为共同坐标")
        _validate_borrowed_macs(series, fields)


def build_chart_view(
    series: dict, comparability: dict | None, fields: list[Any],
) -> dict:
    paper = series.get("paper", {})
    run = series.get("run", {})
    paper_rows = paper.get("rows", [])
    run_rows = run.get("rows", [])
    statuses = _statuses(fields)
    comparability_status = (comparability or {}).get("status", "insufficient")
    axis_mode = series.get("axis_mode", "model")
    paper_unit = normalize_unit(paper.get("unit"))
    run_unit = normalize_unit(run.get("unit"))
    unit = paper_unit or run_unit
    block_reason = ""
    if comparability_status == "conflict":
        reason = next(
            (item.get("message") for item in (comparability or {}).get("reasons", [])
             if item.get("kind") == "conflict"),
            "实验条件存在明确冲突，暂不能直接叠加比较",
        )
        block_reason = reason
    elif statuses.get("preprocessing") == "mismatch":
        block_reason = "分辨率或评估方式存在冲突，禁止直接叠加比较"
    elif statuses.get("unit") == "mismatch":
        block_reason = "单位不一致，禁止直接叠加比较"
    elif not series.get("axis_confirmed"):
        block_reason = "请先确认论文与运行数据的横轴对应关系"
    elif not series.get("unit_confirmed"):
        block_reason = "请先确认两侧单位对应关系"
    elif paper_unit and run_unit and paper_unit != run_unit:
        block_reason = f"单位不一致（论文：{paper_unit}；CSV：{run_unit}）"
    elif axis_mode == "macs_g" and not any(row.get("x") is not None for row in paper_rows):
        block_reason = "论文表格缺少 MACs 坐标，不能按数值轴重绘"
    elif axis_mode == "macs_g" and series.get("borrow_paper_macs"):
        try:
            _validate_borrowed_macs(series, fields)
        except ValueError as error:
            block_reason = str(error)

    run_by_key = {normalize_chart_key(row.get("model")): row for row in run_rows}
    paper_keys = {normalize_chart_key(row.get("model")) for row in paper_rows}
    points = []
    for row in paper_rows:
        key = normalize_chart_key(row.get("model"))
        matched = run_by_key.get(key)
        paper_value = row.get("value")
        run_value = matched.get("value") if matched else None
        paper_x = row.get("x") if axis_mode == "macs_g" else None
        run_x = None
        run_x_source = ""
        if axis_mode == "macs_g":
            if matched and matched.get("x") is not None:
                run_x = matched.get("x")
                run_x_source = "CSV"
            elif matched and series.get("borrow_paper_macs") and paper_x is not None:
                run_x = paper_x
                run_x_source = "论文目标表 MACs"
            elif matched:
                block_reason = block_reason or "运行 CSV 缺少数值横轴，不能按型号直接借用论文 MACs"
        else:
            run_x_source = "按模型名配对"
        points.append({
            "model": row.get("model", ""),
            "paper_value": paper_value,
            "run_value": run_value,
            "paper_raw": row.get("raw_value", ""),
            "run_raw": matched.get("raw_value", "") if matched else "",
            "delta": (
                float(run_value) - float(paper_value)
                if run_value is not None and paper_value is not None else None
            ),
            "delta_text": (
                _delta_text(
                    str(row.get("raw_value", "")),
                    str(matched.get("raw_value", "")) if matched else "",
                    paper_value, run_value,
                )
            ),
            "paper_x": paper_x,
            "run_x": run_x,
            "run_x_source": run_x_source,
            "missing_run": matched is None or run_value is None,
            "paper_excerpt": row.get("source_excerpt"),
            "paper_chunk_id": row.get("chunk_id"),
            "paper_document_id": row.get("document_id"),
            "run_raw_row": matched.get("raw_row") if matched else None,
            "run_source_line": matched.get("source_line") if matched else None,
        })
    if not block_reason and not any(point["run_value"] is not None for point in points):
        block_reason = "运行数据与论文模型没有可配对的点，不能叠加比较"
    if not block_reason and any(
        point["paper_value"] is not None and point["run_value"] is not None
        and point["delta"] is None for point in points
    ):
        block_reason = "存在无法计算差值的数据点"
    overlay_allowed = not block_reason
    if not overlay_allowed:
        delta_mode = "none"
    elif comparability_status == "comparable":
        delta_mode = "direct"
    elif comparability_status == "questionable":
        delta_mode = "reference"
    else:
        delta_mode = "none"
    if delta_mode == "none":
        for point in points:
            point["delta"] = None
            point["delta_text"] = ""
    precision_note = ""
    for point in points:
        paper_precision = (
            len(point["paper_raw"].split(".", 1)[1].split("%", 1)[0])
            if "." in point["paper_raw"] else 0
        )
        run_precision = (
            len(point["run_raw"].split(".", 1)[1].split("%", 1)[0])
            if "." in point["run_raw"] else 0
        )
        if paper_precision == 1 and run_precision > 1:
            precision_note = "论文仅保留一位小数，差值可能受舍入影响。"
            break
    return {
        "points": points,
        "overlay_allowed": overlay_allowed,
        "block_reason": block_reason,
        "delta_mode": delta_mode,
        "unit": unit,
        "metric": paper.get("metric") or run.get("metric") or "",
        "x_axis": axis_mode,
        "rounding_note": precision_note,
        "unmatched_run": [
            row.get("model", "") for row in run_rows
            if normalize_chart_key(row.get("model")) not in paper_keys
        ],
    }

"""Locate a classification result when the text preserves its table structure."""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass

from app.domain.comparison import Evidence, normalize_source_text

TABLE_ID_PATTERN = (
    r"(?:\d+(?:\.\d+)*|[A-Za-z](?:[.-]?\d+)+|[ivxlcdm]{2,}|[a-z])"
)
TABLE_PART_PATTERN = r"\([a-z]\)"
_TABLE_ID_PATTERN = TABLE_ID_PATTERN
_TABLE_PART_PATTERN = TABLE_PART_PATTERN
_CAPTION = re.compile(
    rf"^table\s+({_TABLE_ID_PATTERN})(?:\s*({_TABLE_PART_PATTERN}))?\s*[.:]",
    re.IGNORECASE,
)
_OBJECT_LABEL = re.compile(
    rf"^(?P<kind>table|figure|fig\.?)\s+(?P<number>{_TABLE_ID_PATTERN})"
    rf"(?:\s*(?P<part>{_TABLE_PART_PATTERN}))?(?:\s*[.:])?$",
    re.IGNORECASE,
)
_OBJECT_CAPTION = re.compile(
    rf"^\s*(?P<kind>table|figure|fig\.?)\s+(?P<number>{_TABLE_ID_PATTERN})"
    rf"(?:\s*(?P<part>{_TABLE_PART_PATTERN}))?\s*[.:]",
    re.IGNORECASE | re.MULTILINE,
)
_TABLE_REFERENCE = re.compile(
    rf"\btables?\s+((?:{_TABLE_ID_PATTERN})(?:\s*{_TABLE_PART_PATTERN})?"
    rf"(?:\s*(?:,|/|and|&|to|[-\u2013])\s*(?:{_TABLE_ID_PATTERN})"
    rf"(?:\s*{_TABLE_PART_PATTERN})?)*)(?![A-Za-z0-9])",
    re.IGNORECASE,
)
_TABLE_TOKEN = re.compile(
    rf"({_TABLE_ID_PATTERN})(?:\s*({_TABLE_PART_PATTERN}))?",
    re.IGNORECASE,
)
_HEADER = re.compile(
    r"^(?:model|method|network|backbone)"
    r"(?:\s*(?:$|image\b|size\b|top[- ]?\d|token\b|param\b|params?\b|"
    r"flops?\b|throughput\b|acc(?:uracy)?\b|error\b|#|\())",
    re.IGNORECASE,
)
_METRIC = re.compile(r"\btop[- ]?(\d+)\b\s*(accuracy|acc\.?|error|err\.?)?", re.IGNORECASE)
_COLUMN_METRIC = re.compile(
    r"\b(?:(top[- ]?(\d+))\s*(accuracy|acc\.?|error|err\.?)?"
    r"|(accuracy|acc\.?|error|err\.?))\b",
    re.IGNORECASE,
)
_GROUP = re.compile(r"^(?:\(([a-z])\)\s*)?((?:regular\s+)?"
                    r"imagenet-?\d+k\s+(?:pre[- ]?)?trained\s+models?)\b", re.IGNORECASE)
_DATASET = re.compile(r"\bImageNet(?:-\d+[Kk])?\b", re.IGNORECASE)
_CELL = re.compile(r"(?:[+-]?\d+(?:\.\d+)?(?:%|[kmbgx]|ms)?|-|\u2013)", re.IGNORECASE)
_VALUE = re.compile(r"\d+(?:\.\d+)?%?")
_MIXER_TYPE = re.compile(
    r"^(?:conv|attn(?:ention)?|ssm|pool|mlp)"
    r"(?:\s*\+\s*(?:conv|attn(?:ention)?|ssm|pool|mlp))?$",
    re.IGNORECASE,
)
_SIZE = re.compile(r"\b(\d{2,4})\s*[x×]\s*(\d{2,4})\b", re.IGNORECASE)
_FLATTENED_RESOLUTION = re.compile(r"\b(\d{2,3})\s*2\b", re.IGNORECASE)
_CROP = re.compile(r"\b(?:\d+|single|center|centre|multi)[- ]crop(?: testing)?\b", re.IGNORECASE)
_WIDTH = re.compile(r"\bwidth(?: multiplier)?\s+(\d+(?:\.\d+)?)", re.IGNORECASE)
_SPLIT = re.compile(r"\b(validation|test)\b", re.IGNORECASE)
_CONTEXT_TERMS = (
    "dataset", "data", "split", "model", "metric", "result", "experiment",
    "train", "pre-train", "fine-tun", "validation", "test", "accuracy",
    "error", "seed", "preprocess", "resolution", "结果", "实验",
)


def _table_part(value: str | None) -> str | None:
    match = re.fullmatch(r"\(([a-z])\)", normalize_source_text(value))
    return f"({match.group(1)})" if match else None


def parse_table_label(value: str | None) -> tuple[str, str | None] | None:
    """Return ``(number, optional_part)`` for ``Table 1``, ``A.1``, ``S1`` or ``1(b)``."""
    text = normalize_source_text(value)
    text = re.sub(r"^table\s+", "", text).strip()
    match = re.fullmatch(
        rf"({_TABLE_ID_PATTERN})(?:\s*({_TABLE_PART_PATTERN}))?", text,
    )
    if match is None:
        return None
    return match.group(1), _table_part(match.group(2))


def table_token(value: str | None) -> str | None:
    parsed = parse_table_label(value)
    if parsed is None:
        return None
    return f"{parsed[0]}{parsed[1] or ''}"


def normalize_table_label(value: str | None) -> str | None:
    token = table_token(value)
    return f"table {token}" if token else None


def caption_table_token(text: str | None) -> str | None:
    match = _CAPTION.match((text or "").strip())
    if match is None:
        return None
    return f"{match.group(1).casefold()}{_table_part(match.group(2)) or ''}"


def table_tokens_match(caption: str | None, requested: str | None) -> bool:
    """Match a caption token against a request, allowing a subtable label elsewhere."""
    left, right = table_token(caption), table_token(requested)
    if left is None or right is None:
        return False
    if left == right:
        return True
    requested_parts = parse_table_label(requested)
    caption_parts = parse_table_label(caption)
    return bool(
        requested_parts and caption_parts
        and caption_parts[0] == requested_parts[0]
        and caption_parts[1] is None
        and requested_parts[1] is not None
    )


def table_reference_tokens(text: str | None) -> set[str]:
    tokens: set[str] = set()
    for reference in _TABLE_REFERENCE.finditer(normalize_source_text(text)):
        for token in _TABLE_TOKEN.finditer(reference.group(1)):
            number = token.group(1).casefold()
            part = _table_part(token.group(2)) or ""
            tokens.add(f"{number}{part}")
    return tokens


def normalize_object_label(value: str | None) -> str | None:
    """Canonicalize Table/Figure designators while retaining appendix prefixes and parts."""
    text = normalize_source_text(value)
    match = _OBJECT_LABEL.fullmatch(text)
    if match is None:
        return None
    kind = "figure" if match.group("kind").startswith("fig") else "table"
    part = _table_part(match.group("part")) or ""
    return f"{kind} {match.group('number')}{part}"


def object_label_kind(value: str | None) -> str | None:
    normalized = normalize_object_label(value)
    return normalized.split(" ", 1)[0] if normalized else None


def caption_object_label(text: str | None) -> str | None:
    match = _OBJECT_CAPTION.search(text or "")
    if match is None:
        return None
    kind = "figure" if match.group("kind").casefold().startswith("fig") else "table"
    return f"{kind} {match.group('number').casefold()}{_table_part(match.group('part')) or ''}"


_APPENDIX_HEADING = re.compile(
    r"(?im)^\s*(appendix\s+[a-z0-9]+|supplementary(?:\s+material)?(?:\s+[a-z0-9]+)?)\b",
)


def evidence_location(
    chunks: list[dict], chunk_id: int | None, table_hint: str | None = None,
) -> dict[str, str]:
    """Describe only an unambiguous caption visible in the selected chunk.

    Neighbouring chunks can belong to a different table or appendix section. The
    selected chunk is never combined with nearby captions or headings, and a
    requested target never overwrites an observed caption. Ambiguous metadata
    stays blank.
    """
    location: dict[str, str] = {}
    if chunk_id is None:
        return location
    selected = next((
        chunk for chunk in chunks
        if int(chunk.get("id", 0)) == int(chunk_id)
    ), None)
    if selected is None:
        return location
    if selected.get("filename"):
        location["filename"] = str(selected["filename"])
    if selected.get("role"):
        location["role"] = str(selected["role"])
    if selected.get("section"):
        location["section"] = str(selected["section"])
    if selected.get("table_label") and "table" not in location:
        location["table"] = str(selected["table_label"])
    if selected.get("figure_label") and "figure" not in location:
        location["figure"] = str(selected["figure_label"])
    text = str(selected.get("content") or "")
    if "table" not in location and "figure" not in location:
        captions = list(dict.fromkeys(
            f"{'figure' if match.group('kind').casefold().startswith('fig') else 'table'} "
            f"{match.group('number').casefold()}{_table_part(match.group('part')) or ''}"
            for match in _OBJECT_CAPTION.finditer(text)
        ))
        if len(captions) == 1:
            kind, _ = captions[0].split(" ", 1)
            location[kind] = captions[0]
    return location


def _subtable_part(text: str) -> str | None:
    match = re.match(r"^\s*\(([a-z])\)(?:\s|$)", normalize_source_text(text))
    if match:
        return f"({match.group(1)})"
    return None


def _table_matches_caption(
    caption: str | None, requested: tuple[str, str | None],
    row_text: str = "", group_text: str = "",
) -> bool:
    caption_parts = _caption_table_parts(caption or "")
    if caption_parts is None or caption_parts[0] != requested[0]:
        return False
    requested_part = requested[1]
    caption_part = caption_parts[1]
    if requested_part is None:
        return caption_part is None
    if caption_part is not None:
        return caption_part == requested_part
    return requested_part in {
        _subtable_part(row_text),
        _subtable_part(group_text),
    }


@dataclass(frozen=True)
class PaperResult:
    fields: dict[str, Evidence]

    @property
    def value(self) -> str:
        return self.fields["value"].value or ""

    @property
    def chunk_id(self) -> int | None:
        return self.fields["value"].chunk_id

    @property
    def excerpt(self) -> str:
        return self.fields["value"].excerpt or ""

    @property
    def unit(self) -> str | None:
        return self.fields.get("unit", Evidence()).value

    def evidence(self) -> dict[str, Evidence]:
        return self.fields


# An original line and the chunk it actually occurs in.
_Line = tuple[int, str]


def _lines(chunks: list[tuple[int, str]]) -> list[_Line]:
    entries: list[_Line] = []
    previous = ""
    for chunk_id, text in chunks:
        # Ingestion overlaps adjacent chunks by at most 180 characters.
        overlap = next((n for n in range(min(180, len(text), len(previous)), 23, -1)
                        if previous.endswith(text[:n])), 0)
        entries.extend((chunk_id, line.strip()) for line in text[overlap:].splitlines()
                       if line.strip())
        previous = text
    return entries


def _header(
    lines: list[_Line], index: int,
) -> tuple[int, list[tuple[_Line, re.Match, _Line | None]], bool] | None:
    """Recognize a one- or multi-row metric header and its separate unit row."""
    if not _HEADER.match(lines[index][1]):
        return None
    prefixes: list[str] = []
    columns: list[tuple[int, _Line, re.Match]] = []
    front = False
    header_end = index
    for end in range(index, min(index + 14, len(lines))):
        row = lines[end]
        matches = list(_COLUMN_METRIC.finditer(unicodedata.normalize("NFKC", row[1])))
        if matches:
            if not columns:
                prefix = normalize_source_text(
                    " ".join(prefixes + [row[1][:matches[0].start()]]),
                )
                front = bool(_HEADER.fullmatch(prefix))
            columns.extend((end, row, match) for match in matches)
            header_end = end
            continue
        if columns:
            if re.fullmatch(r"\s*\(?\s*%\s*\)?\s*", row[1]):
                header_end = end
                continue
            break
        if end > index and _looks_like_data_row(row[1]):
            return None
        prefixes.append(row[1])
    if not columns:
        return None
    resolved: list[tuple[_Line, re.Match, _Line | None]] = []
    for line_index, row, match in columns:
        unit = None
        if "%" in row[1][match.end():]:
            unit = row
        else:
            unit = next((
                candidate for candidate in lines[line_index + 1:header_end + 1]
                if re.fullmatch(r"\s*\(?\s*%\s*\)?\s*", candidate[1])
            ), None)
        resolved.append((row, match, unit))
    return header_end, resolved, not front


def _same_metric(left: re.Match, right: re.Match) -> bool:
    if left[1] != right[1]:
        return False
    left_kind = (left[2] or "").casefold()
    right_kind = (right[2] or "").casefold()
    if not left_kind or not right_kind:
        return True
    return left_kind[:3] == right_kind[:3]


def _metric_label(line: _Line, match: re.Match) -> str:
    value = match[0]
    if line[1][match.end():match.end() + 1] == ".":
        value += "."
    return value.strip()


def _looks_like_data_row(text: str) -> bool:
    tokens = text.replace("|", " ").split()
    return bool(tokens) and not _CELL.fullmatch(tokens[0]) and sum(
        bool(_CELL.fullmatch(token.strip(",()"))) for token in tokens
    ) >= 2


def _explicit_metric(
    lines: list[_Line], request: re.Match, caption: _Line | None,
    caption_index: int | None = None,
    *, context_lines: list[_Line] | None = None,
) -> Evidence | None:
    """Find a Top-N definition stated beside the same table, not a global match."""
    if caption is None:
        return None
    if caption_index is None:
        caption_index = next((i for i, line in enumerate(lines) if line == caption), None)
    if caption_index is None:
        return None
    captions = [i for i, line in enumerate(lines) if _CAPTION.match(line[1])]
    previous = max((i for i in captions if i < caption_index), default=-1)
    following = min((i for i in captions if i > caption_index), default=len(lines))
    for line in lines[previous + 1:following]:
        text = normalize_source_text(line[1])
        for match in _METRIC.finditer(text):
            if _same_metric(request, match):
                return _evidence(line, match[0])
    # A table with a bare Acc header can be tied to the same paper's explicit
    # ImageNet Top-1 figure label. This is deliberately narrow: the label must
    # name both ImageNet and the requested Top-N accuracy.
    if caption is not None and _DATASET.search(caption[1]) and request[1] in {"1", "5"}:
        kind = (request[2] or "").casefold().rstrip(".")
        if kind in {"accuracy", "acc"}:
            wanted = f"top-{request[1]} accuracy"
            for line in (context_lines or lines):
                text = normalize_source_text(line[1])
                if "imagenet" in text and wanted in text:
                    return Evidence(wanted, line[1], line[0])
    return None


def _model_row(line: str, model: str) -> tuple[str, list[str]] | None:
    row = re.sub(r"^[•*]\s*", "", unicodedata.normalize("NFKC", line))
    name = re.match(rf"{re.escape(model)}(?![\w/-])(?:\s*\(\d+(?:\.\d+)?\))?", row, re.IGNORECASE)
    if name is None:
        return None
    tail = re.sub(r"^(?:\s*(?:\[[^\]]+\]|\([^()]*\)))+", "", row[name.end():])
    parts = tail.split()
    first_cell = next((i for i, part in enumerate(parts) if _CELL.fullmatch(part)), None)
    if first_cell is None:
        return None
    if first_cell and not _MIXER_TYPE.fullmatch(" ".join(parts[:first_cell])):
        return None
    cells = parts[first_cell:]
    if not cells or not all(_CELL.fullmatch(cell) for cell in cells):
        return None
    return name[0], cells


def _section(
    lines: list[_Line], row: int,
) -> tuple[
    tuple[int, list[tuple[_Line, re.Match, _Line | None]], bool],
    _Line | None,
    _Line | None,
] | None:
    group = None
    for index in range(row - 1, max(-1, row - 65), -1):
        source = lines[index]
        if _CAPTION.match(source[1]):
            return None
        if _GROUP.match(source[1]) and group is None:
            group = source
        header = _header(lines, index)
        if header is not None and header[0] < row:
            if group is None and index > 0 and _GROUP.match(lines[index - 1][1]):
                group = lines[index - 1]
            break
    else:
        return None
    before = next((lines[j] for j in range(index - 1, max(-1, index - 8), -1)
                   if _CAPTION.match(lines[j][1])), None)
    after = None
    for j in range(row + 1, min(len(lines), row + 180)):
        if _CAPTION.match(lines[j][1]):
            after = lines[j]
            break
        if re.match(r"^(?:we|our|the|compared)\s", lines[j][1], re.IGNORECASE):
            break
    # A caption directly before the header is eligible. After-caption tables use
    # the first caption following the block rather than searching by number.
    return header, group, after or before


def _scope_matches(
    qualifier: str, row: str, variant: str, group: str, caption: str, group_position: str,
) -> bool:
    requested_dataset = _requested_dataset(qualifier)
    if requested_dataset:
        haystack = f"{group} {caption} {row}".casefold()
        if requested_dataset.casefold() not in haystack:
            return False
    group_dataset = _DATASET.search(group)
    marked_group = re.search(r"\b(ImageNet-\d+K)[- ]+(?:pre[- ]?)?trained\b", qualifier, re.IGNORECASE)
    if marked_group:
        if group_dataset is None or group_dataset[0].casefold() != marked_group[1].casefold():
            return False
        pretraining = bool(re.search(r"pre[- ]?trained", group, re.IGNORECASE))
        if bool(re.search(r"pre[- ]?trained", marked_group[0])) != pretraining:
            return False
    if (position := re.search(r"(upper|lower) group", qualifier)) and position[1] != group_position:
        return False
    if width := _WIDTH.search(qualifier):
        width_text = re.search(r"\((\d+(?:\.\d+)?)\)", variant)
        # A width suffix distinguishes the scaled row from the unqualified row.
        if float(width_text[1] if width_text else "1") != float(width[1]):
            return False
    if size := _SIZE.search(qualifier):
        width, height = size.groups()
        resolution = rf"\b(?:{width}\s*[x×]\s*{height}"
        if width == height:
            resolution += rf"|{width}\s*2"
        resolution += r")\b"
        if not re.search(resolution, normalize_source_text(f"{group} {caption} {row}")):
            return False
    requested_split = _SPLIT.search(qualifier)
    reported_split = _SPLIT.search(caption)
    if requested_split and reported_split and requested_split[0] != reported_split[0].casefold():
        return False
    crop = _CROP.search(qualifier)
    return crop is None or not crop[0][0].isdigit() or crop[0] in normalize_source_text(caption)


def _requested_dataset(qualifier: str) -> str | None:
    """Read a known dataset name or the first explicit qualifier segment."""
    if match := _DATASET.search(qualifier):
        return match[0]
    first = qualifier.split(",", 1)[0].strip()
    if not first or re.match(r"^\d", first):
        return None
    if re.search(
        r"\b(?:upper|lower)\s+group\b|\br\s*=|pre[- ]?train|evaluat|resolution|"
        r"\bwidth(?:\s+multiplier)?\b|\b(?:single|multi|center|centre)[- ]?crop\b",
        first,
    ):
        return None
    return first


def requested_dataset(qualifier: str | None) -> str | None:
    return _requested_dataset(qualifier or "")


def _group_position(lines: list[_Line], row: int, group: _Line | None) -> str:
    if group is None:
        return ""
    first = next((i for i in range(row - 1, max(-1, row - 65), -1)
                  if _CAPTION.match(lines[i][1])), max(0, row - 64))
    last = next((i for i in range(row + 1, min(len(lines), row + 65))
                 if _CAPTION.match(lines[i][1])), min(len(lines), row + 65))
    groups = list(dict.fromkeys(text for _, text in lines[first:last] if _GROUP.match(text)))
    if len(groups) == 2 and group[1] in groups:
        return "upper" if group[1] == groups[0] else "lower"
    return ""


def _evidence(line: _Line, value: str) -> Evidence:
    return Evidence(value, line[1], line[0])


def _table_result(
    line: _Line, model: str, cells: list[str], metric: re.Match,
    header: tuple[int, list[tuple[_Line, re.Match]], bool], group: _Line | None,
    caption: _Line | None, explicit_metric: Evidence | None,
) -> PaperResult | None:
    _, columns, trailing = header
    if len(cells) < len(columns):
        return None
    table_text = caption[1] if caption else ""
    matches = []
    for index, (header_line, label, unit_line) in enumerate(columns):
        top = label[2]
        kind = (label[3] or label[4] or "").casefold()[:3]
        requested_kind = (metric[2] or "").casefold()[:3]
        exact = top == metric[1] and (not kind or not requested_kind or kind == requested_kind)
        bare_accuracy = (
            top is None and kind == "acc" and metric[1] == "1"
            and (not requested_kind or requested_kind.startswith("acc"))
        )
        if exact or bare_accuracy:
            cell = cells[index - len(columns) if trailing else index]
            resolved_metric = (
                explicit_metric if explicit_metric and (top is None or not kind)
                else _evidence(header_line, _metric_label(header_line, label))
            )
            matches.append((cell, resolved_metric, unit_line))
    if len(matches) != 1:
        return None
    value, metric_evidence, unit_line = matches[0]
    if not _VALUE.fullmatch(value):
        return None
    evidence = {"value": _evidence(line, value), "model": _evidence(line, model),
                "metric": metric_evidence}
    if group and (heading := _GROUP.match(group[1])):
        evidence["training"] = _evidence(group, heading[2])
    if caption:
        for key, pattern in (("dataset", _DATASET), ("split", _SPLIT), ("preprocessing", _CROP)):
            values = {value.casefold(): value for value in pattern.findall(table_text)}
            if len(values) == 1:
                evidence[key] = _evidence(caption, next(iter(values.values())))
        if "preprocessing" not in evidence:
            size = _SIZE.search(table_text)
            if size:
                evidence["preprocessing"] = _evidence(caption, size.group(0))
            else:
                for match in _FLATTENED_RESOLUTION.finditer(table_text):
                    prefix = normalize_source_text(
                        table_text[max(0, match.start() - 40): match.start()],
                    )
                    if re.search(r"\b(?:resolution|input|size|at)\b", prefix):
                        value = f"{match.group(1)}2"
                        if 96 <= int(match.group(1)) <= 1024:
                            evidence["preprocessing"] = _evidence(caption, value)
                        break
    if value.endswith("%"):
        evidence["unit"] = _evidence(line, "%")
    elif unit_line:
        evidence["unit"] = _evidence(unit_line, "%")
    elif caption and re.search(r"\(\s*%", table_text):
        evidence["unit"] = _evidence(caption, "%")
    return PaperResult(evidence)


def _prose_results(lines: list[_Line], metric: re.Match, model: str) -> list[PaperResult]:
    # Single-result prose starts with the model and reports one explicit percentage.
    pattern = re.compile(
        rf"^{re.escape(model)}\s+(?:achieves|obtains|reports)\s+"
        r"(?P<value>\d+(?:\.\d+)?%)\s+(?P<label>top[- ]?[15]\s+(?:accuracy|error))\b",
        re.IGNORECASE,
    )
    results = []
    for line in lines:
        match = pattern.match(line[1])
        if match and (label := _METRIC.match(match["label"])) and label.groups() == metric.groups():
            results.append(PaperResult({
                "value": _evidence(line, match["value"]), "model": _evidence(line, line[1][:len(model)]),
                "metric": _evidence(line, match["label"]), "unit": _evidence(line, "%"),
            }))
    return results


_MATRIX_MODEL = re.compile(r"\b(?:ViT-[A-Za-z0-9]+/\d+|Swin-[A-Za-z0-9]+)\b", re.IGNORECASE)
_MATRIX_GROUP = re.compile(r"^(ImageNet-\d+k|ImageNet|JFT-\d+M)\s+", re.IGNORECASE)


def _panel_results(
    lines: list[_Line], metric: re.Match, model: str, table: str | None,
    table_part: str | None, qualifier: str,
) -> list[PaperResult]:
    """Read a numeric panel whose model label follows its rows."""
    requested_r = re.search(r"\br\s*=\s*(\d+)\b", qualifier)
    if (
        not requested_r
        or metric[1] != "1"
        or metric[2].casefold().rstrip(".") not in {"accuracy", "acc"}
    ):
        return []
    requested_table = parse_table_label(table) if table else None
    results = []
    for index, header in enumerate(lines):
        if (index == 0 or lines[index - 1][1] != "[PDF table panel]"
                or not re.match(r"^r\s+acc\s+drop\b", header[1], re.IGNORECASE)):
            continue
        rows = []
        label = caption = dataset_line = None
        for offset, line in enumerate(lines[index + 1:index + 40], index + 1):
            if _CAPTION.match(line[1]):
                caption = line
                dataset_line = next((item for item in lines[offset:offset + 3]
                                     if _DATASET.search(item[1])), None)
                break
            if re.match(r"^\([ab]\)\s+", line[1]):
                label = line
            elif match := re.match(r"^(\d+)\s+(\d+(?:\.\d+)?)\s+", line[1]):
                rows.append((line, match))
        if not label or not caption:
            continue
        name = re.search(r"\(([ab])\)\s+([^ .]+)", label[1])
        if not name or name[2].casefold() != model.casefold():
            continue
        caption_parts = _caption_table_parts(caption[1])
        if (
            table_part
            and name[1] != table_part
            and (caption_parts is None or caption_parts[1] != f"({table_part})")
        ):
            continue
        if requested_table and (
            caption_parts is None or caption_parts[0] != requested_table[0]
        ):
            continue
        dataset = (
            _DATASET.search(caption[1])
            or (_DATASET.search(dataset_line[1]) if dataset_line else None)
        )
        if (requested_dataset := _requested_dataset(qualifier)) and (
            not dataset or requested_dataset.casefold() != dataset[0].casefold()
        ):
            continue
        explicit_metric = _explicit_metric(lines, metric, caption, offset)
        for line, match in rows:
            if match[1] != requested_r[1]:
                continue
            fields = {"value": _evidence(line, match[2]), "model": _evidence(label, name[2]),
                      "metric": _evidence(header, "acc")}
            if explicit_metric:
                fields["metric"] = explicit_metric
            if dataset:
                fields["dataset"] = _evidence(
                    caption if _DATASET.search(caption[1]) else dataset_line, dataset[0],
                )
            results.append(PaperResult(fields))
    return results


def _caption_table_parts(text: str) -> tuple[str, str | None] | None:
    match = _CAPTION.match(text.strip())
    if match is None:
        return None
    return match.group(1).casefold(), _table_part(match.group(2))


def _matrix_results(
    lines: list[_Line], metric: re.Match, model: str, table: str | None, qualifier: str,
) -> list[PaperResult]:
    """Read tables with model columns and dataset rows when all columns are present."""
    results = []
    for index, header in enumerate(lines):
        models = list(_MATRIX_MODEL.finditer(header[1]))
        names = [item[0].casefold() for item in models]
        if len(names) < 2 or names.count(model.casefold()) != 1:
            continue
        if _MATRIX_MODEL.sub("", header[1]).strip():
            continue
        column = names.index(model.casefold())
        rows = []
        caption = None
        group = None
        for line in lines[index + 1:index + 45]:
            if _CAPTION.match(line[1]):
                caption = line
                break
            text = line[1]
            match = _MATRIX_GROUP.match(text)
            if match and re.match(r"(?:CIFAR|ImageNet ReaL|Oxford)", text[match.end():], re.IGNORECASE):
                group = (line, match[1])
                text = text[match.end():]
            cells = text.split()
            if len(cells) <= len(models) or not all(_CELL.fullmatch(c) for c in cells[-len(models):]):
                continue
            dataset = " ".join(cells[:-len(models)])
            rows.append((line, dataset, cells[-len(models):], group))
        if caption is None:
            continue
        caption_parts = _caption_table_parts(caption[1])
        requested_table = parse_table_label(table) if table else None
        if requested_table and (
            caption_parts is None or caption_parts[0] != requested_table[0]
        ):
            continue
        caption_metric = _METRIC.search(caption[1])
        if not caption_metric or caption_metric.groups() != metric.groups():
            continue
        pretraining = re.search(r"pre[- ]?train(?:ed|ing)?\s+([a-z0-9-]+)", qualifier, re.IGNORECASE)
        dataset_hint = re.search(r"evaluat(?:ion|ed)\s+([a-z0-9-]+)", qualifier, re.IGNORECASE)
        requested_dataset = _requested_dataset(qualifier)
        if dataset_hint is None and requested_dataset and not re.search(
            r"pre[- ]?train", qualifier, re.IGNORECASE,
        ):
            dataset_hint_value = requested_dataset
        else:
            dataset_hint_value = dataset_hint[1] if dataset_hint else None
        for line, dataset, cells, group in rows:
            if not group or not _VALUE.fullmatch(cells[column]):
                continue
            if pretraining and group[1].casefold() != pretraining[1].casefold():
                continue
            if dataset_hint_value and dataset.casefold() != dataset_hint_value.casefold():
                continue
            fields = {
                "value": _evidence(line, cells[column]),
                "model": _evidence(header, models[column][0]),
                "metric": _evidence(caption, caption_metric[0]),
                "dataset": _evidence(line, dataset),
                "training": _evidence(group[0], group[1]),
            }
            if "%" in caption[1]:
                fields["unit"] = _evidence(caption, "%")
            results.append(PaperResult(fields))
    return results


def locate_paper_result(
    chunks: list[tuple[int, str]], metric: str, model: str | None = None,
    table: str | None = None, qualifier: str | None = None, *,
    selected_row: tuple[int, str] | None = None,
    metric_context: list[tuple[int, str]] | None = None,
) -> PaperResult | None:
    request = _METRIC.search(normalize_source_text(metric))
    requested_table = parse_table_label(table) if table else None
    if not model or not request or not request[2] or (table and requested_table is None):
        return None
    entries = _lines(chunks)
    context_entries = _lines(metric_context) if metric_context else None
    results = []
    qualifier = normalize_source_text(qualifier)
    for index, line in enumerate(entries):
        parsed = _model_row(line[1], model)
        if parsed is None or (section := _section(entries, index)) is None:
            continue
        name, cells = parsed
        header, group, caption = section
        caption_text = caption[1] if caption else ""
        group_text = group[1] if group else ""
        if requested_table and not _table_matches_caption(
            caption_text, requested_table, line[1], group_text,
        ):
            continue
        group_position = _group_position(entries, index, group) if " group" in qualifier else ""
        if not _scope_matches(qualifier, line[1], name, group_text, caption_text, group_position):
            continue
        explicit_metric = _explicit_metric(
            entries, request, caption, context_lines=context_entries,
        )
        result = _table_result(
            line, name, cells, request, header, group, caption, explicit_metric,
        )
        if result:
            results.append(result)
    if not results:
        results = _matrix_results(entries, request, model, table, qualifier)
    if not results:
        results = _panel_results(
            entries, request, model, table,
            requested_table[1].strip("()") if requested_table and requested_table[1] else None,
            qualifier,
        )
    if not results and not table and not qualifier:
        results = _prose_results(entries, request, model)
    if selected_row is not None:
        chunk_id, excerpt = selected_row
        results = [result for result in results if result.chunk_id == chunk_id
                   and normalize_source_text(result.excerpt) in normalize_source_text(excerpt)]
    unique = {(normalize_source_text(item.excerpt), item.value,
               item.fields.get("training", Evidence()).value): item for item in results}
    return next(iter(unique.values())) if len(unique) == 1 else None


def rank_paper_chunks(
    chunks: list[tuple[int, str]], metric: str, model: str | None = None,
    table: str | None = None, qualifier: str | None = None, limit: int = 12,
) -> list[tuple[int, str]]:
    parsed_table = parse_table_label(table) if table else None
    caption_pattern = None
    if parsed_table:
        part = re.escape(parsed_table[1] or "")
        caption_pattern = re.compile(
            rf"^\s*table\s+{re.escape(parsed_table[0])}(?:\s*{part})?\s*[.:]",
            re.IGNORECASE,
        )
    metric = metric.casefold()
    metric_terms = [
        term for term in re.findall(r"[a-z0-9]+(?:-[a-z0-9]+)*", metric)
        if len(term) > 1 and term not in {"check", "table"}
    ]
    qualifier_terms = set(re.findall(r"[a-z0-9-]{3,}", normalize_source_text(qualifier)))
    scores = []
    priority = set()
    for index, (_, text) in enumerate(chunks):
        folded = text.casefold()
        lines = text.splitlines()
        score = (4 * int(metric in folded) + 3 * sum(term in folded for term in metric_terms)
                 + sum(term in folded for term in _CONTEXT_TERMS)
                 + 3 * sum(term in folded for term in qualifier_terms))
        if model and any(_model_row(line.strip(), model) for line in lines):
            score += 45
            priority.add(index)
        if caption_pattern and any(caption_pattern.match(line.strip()) for line in lines):
            score += 60
            priority.add(index)
        scores.append(score)
    chosen: dict[int, None] = {}
    for index in sorted(range(len(chunks)), key=lambda index: (-scores[index], index)):
        for nearby in (index, index - 1, index + 1) if index in priority else (index,):
            if 0 <= nearby < len(chunks) and len(chosen) < limit:
                chosen.setdefault(nearby, None)
        if len(chosen) >= limit:
            break
    return [chunks[index] for index in chosen]


_NUMERIC_HEADER = re.compile(
    r"(?:image\s*size|resolution|input\s*size|#?param(?:s|eters?)?\.?|flops?\.?|"
    r"macs?|throughput|latency|speed|top[- ]?\d(?:\s*(?:acc(?:uracy)?\.?|err(?:or)?\.?))?|"
    r"acc(?:uracy)?\.?|err(?:or)?\.?|madds?|cpu|map|miou|ratio(?:-to-[a-z]+)?)",
    re.IGNORECASE,
)


def _header_lines(lines: list[_Line], header_end: int) -> list[_Line]:
    for index in range(header_end, max(-1, header_end - 15), -1):
        if _HEADER.match(lines[index][1]):
            return lines[index:header_end + 1]
    return []


def _numeric_columns(header_lines: list[_Line]) -> list[tuple[str, _Line]]:
    if not header_lines:
        return []
    parts: list[str] = []
    spans: list[tuple[int, int, _Line]] = []
    offset = 0
    for line in header_lines:
        text = line[1]
        spans.append((offset, offset + len(text), line))
        parts.append(text)
        offset += len(text) + 1
    flat = " ".join(parts)
    columns = []
    for match in _NUMERIC_HEADER.finditer(flat):
        line = next(
            (item for start, end, item in spans if start <= match.start() <= end),
            header_lines[-1],
        )
        columns.append((match.group(0), line))
    return columns


def _split_model_row(line: str) -> tuple[str, list[str]] | None:
    row = re.sub(r"^[•*]\s*", "", unicodedata.normalize("NFKC", line))
    row = re.sub(r"\[[^\]]+\]", "", row)
    row = re.sub(r"\([^()]*[A-Za-z][^()]*\)", "", row)
    tokens = row.split()
    first_cell = next((i for i, token in enumerate(tokens) if _CELL.fullmatch(token)), None)
    if first_cell is None or first_cell == 0:
        return None
    before = tokens[:first_cell]
    for length in (3, 2, 1):
        if length <= len(before) and _MIXER_TYPE.fullmatch(" ".join(before[-length:])):
            before = before[:-length]
            break
    if not before:
        return None
    cells = tokens[first_cell:]
    if not all(_CELL.fullmatch(cell) for cell in cells):
        return None
    return " ".join(before).strip(), cells


def _cell_number(cell: str | None) -> float | None:
    match = re.match(r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)", cell or "")
    return float(match.group(0)) if match else None


def extract_table_rows(
    chunks: list[tuple[int, str]], metric: str, table: str | None,
    qualifier: str | None = None,
) -> list[dict]:
    """Extract numeric rows from one target table for the chart comparison view."""
    request = _METRIC.search(normalize_source_text(metric))
    requested_table = parse_table_label(table)
    if not request or not request[2] or requested_table is None:
        return []
    entries = _lines(chunks)
    qualifier_text = normalize_source_text(qualifier)
    header_cache: dict[int, tuple[list[tuple[str, _Line]], int | None, int | None, _Line | None]] = {}
    rows: list[dict] = []
    seen: set[tuple[str, str]] = set()
    for index, line in enumerate(entries):
        parsed = _split_model_row(line[1])
        if parsed is None:
            continue
        model, cells = parsed
        section = _section(entries, index)
        if section is None:
            continue
        header, group, caption = section
        if caption is None:
            continue
        if not _table_matches_caption(
            caption[1], requested_table, line[1], group[1] if group else "",
        ):
            continue
        if not _scope_matches(
            qualifier_text, line[1], model, group[1] if group else "", caption[1], "",
        ):
            continue
        header_end = header[0]
        if header_end not in header_cache:
            numeric = _numeric_columns(_header_lines(entries, header_end))
            metric_index = mac_index = None
            unit_line = None
            requested_kind = (request[2] or "").casefold()[:3]
            for column_index, (label, _) in enumerate(numeric):
                column_metric = _COLUMN_METRIC.search(label)
                if column_metric is not None:
                    top = column_metric[2]
                    kind = (column_metric[3] or column_metric[4] or "").casefold()[:3]
                    exact = top == request[1] and (
                        not kind or not requested_kind or kind == requested_kind
                    )
                    bare = (
                        top is None and kind == "acc" and request[1] == "1"
                        and (not requested_kind or requested_kind.startswith("acc"))
                    )
                    if exact or bare:
                        metric_index = column_index
                        unit_line = next((
                            unit for _, match, unit in header[1]
                            if normalize_source_text(match[0]) == normalize_source_text(label)
                        ), None)
                if re.search(r"\bmacs?\b", label, re.IGNORECASE):
                    mac_index = column_index
            header_cache[header_end] = (numeric, metric_index, mac_index, unit_line)
        numeric, metric_index, mac_index, unit_line = header_cache[header_end]
        if metric_index is None or len(cells) <= metric_index:
            continue
        value_cell = cells[metric_index]
        value = _cell_number(value_cell)
        if value is None or not _VALUE.fullmatch(value_cell):
            continue
        x = _cell_number(cells[mac_index]) if mac_index is not None and len(cells) > mac_index else None
        key = (model.casefold(), line[1])
        if key in seen:
            continue
        seen.add(key)
        rows.append({
            "model": model,
            "x": x,
            "value": value,
            "raw_value": value_cell,
            "unit": "%" if value_cell.endswith("%") or unit_line else "",
            "source_excerpt": line[1],
            "chunk_id": line[0],
            "source_type": "auto",
        })
    return rows

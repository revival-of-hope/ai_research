"""Domain rules for paper/result comparison and researcher review."""

import re
import unicodedata
from dataclasses import asdict, dataclass, replace
from dataclasses import field as dataclass_field
from decimal import Decimal, InvalidOperation
from typing import Literal

FieldKey = Literal[
    "dataset", "version", "split", "model", "training", "preprocessing",
    "seed", "metric", "unit", "value",
]
FieldStatus = Literal["aligned", "mismatch", "questionable", "unknown"]
ReviewStatus = Literal["pending", "confirmed", "unresolved"]
ComparabilityStatus = Literal["conflict", "insufficient", "questionable", "comparable"]
SourceType = Literal["extracted", "manual", "derived", "legacy"]

FIELD_LABELS: dict[str, str] = {
    "dataset": "数据集",
    "version": "数据集版本",
    "split": "数据划分",
    "model": "模型或方法",
    "training": "训练与预训练条件",
    "preprocessing": "预处理",
    "seed": "随机种子",
    "metric": "指标名称",
    "unit": "指标单位或定义",
    "value": "指标数值",
}


class ComparisonNotFound(Exception):
    pass


class ComparisonConflict(Exception):
    pass


class ComparisonTimeout(Exception):
    pass


class EvidenceExtractionError(Exception):
    """A safe, user-facing failure of the external evidence extraction."""


@dataclass
class Evidence:
    value: str | None = None
    excerpt: str | None = None
    chunk_id: int | None = None
    document_id: int | None = dataclass_field(default=None, compare=False)
    source_type: SourceType = dataclass_field(default="extracted", compare=False)
    scope: str = dataclass_field(default="", compare=False)
    location: dict[str, str] = dataclass_field(default_factory=dict, compare=False)
    supporting_refs: list[dict] = dataclass_field(default_factory=list, compare=False)


@dataclass
class ExtraConditionCandidate:
    key: str
    label: str
    evidence: Evidence
    scope: str = ""


class EvidenceMap(dict[str, Evidence]):
    """Standard field evidence plus optional task-specific conditions."""

    def __init__(
        self,
        *args,
        extra_conditions: list[ExtraConditionCandidate] | None = None,
        **kwargs,
    ):
        super().__init__(*args, **kwargs)
        self.extra_conditions = list(extra_conditions or [])


@dataclass
class ComparedField:
    key: str
    label: str
    paper: Evidence
    run: Evidence
    status: FieldStatus
    review_status: ReviewStatus = "pending"
    note: str = ""


@dataclass
class ExtraCondition:
    key: str
    label: str
    paper: Evidence
    run: Evidence
    status: FieldStatus
    review_status: ReviewStatus = "pending"
    note: str = ""
    scope: str = ""


def normalize_source_text(value: str | None) -> str:
    """Normalize PDF ligatures and line-wrap hyphenation for literal evidence checks."""
    text = unicodedata.normalize("NFKC", value or "").casefold()
    text = re.sub(r"(?<=\w)-\s+(?=\w)", "", text)
    # PDF extraction sometimes separates the T and op of a Top-N header.
    text = re.sub(r"\bt\s+op[- ]?(\d)\b", r"top-\1", text)
    return " ".join(text.split())


def source_contains_excerpt(content: str | None, excerpt: str | None) -> bool:
    """Check an excerpt against source text, including a line-wrapped final word.

    A selection may end at a hyphenated line break such as ``Im-`` or ``dif-``.
    ``normalize_source_text`` joins the hyphen when the following fragment is
    present. At the end of an excerpt there is no following fragment, so verify
    the completed prefix instead of treating the hyphen as a missing character.
    """
    content_text = normalize_source_text(content)
    excerpt_text = normalize_source_text(excerpt)
    if not content_text or not excerpt_text:
        return False
    if excerpt_text in content_text:
        return True
    if re.search(r"[a-z0-9]-$", excerpt_text):
        prefix = re.sub(r"[a-z0-9]-$", "", excerpt_text).rstrip()
        return len(prefix) >= 3 and prefix in content_text
    return False


def _normalized(value: str | None) -> str:
    return normalize_source_text(value)


_SPLIT_CANONICAL: tuple[tuple[str, str], ...] = (
    ("test-dev", "test-dev"),
    ("validation", "validation"),
    ("val", "validation"),
    ("testing", "test"),
    ("test", "test"),
    ("training", "training"),
    ("train", "training"),
)
_SPLIT_ALTERNATION = "|".join(pattern for pattern, _ in _SPLIT_CANONICAL)
_CROP_ALTERNATION = r"(?:\d+|single|multi|center|centre|ten)\s*[- ]?\s*(?:crops?|patch(?:es)?)"


def _normalized_split(value: str | None) -> str:
    """Reduce a split description such as '50k validation images' to its partition."""
    text = _normalized(value)
    for pattern, canonical in _SPLIT_CANONICAL:
        if re.search(rf"\b{re.escape(pattern)}\b", text):
            return canonical
    return text


def _normalized_dataset(value: str | None) -> str:
    """Separate an evaluation dataset name from the split words that follow it."""
    text = _normalized(value)
    text = re.sub(r"^(?:the|a|an)\s+", "", text)
    text = re.sub(
        rf"\s*\(?(?:{_SPLIT_ALTERNATION})\b(?:\s+(?:set|split|partition|images|subset))?\)?\s*$",
        "",
        text,
    )
    text = re.sub(r"\s+(?:dataset|set|images|split)$", "", text)
    text = text.strip(" ,;:()")
    return re.sub(r"^imagenet[- ]?(\d+k)$", r"imagenet-\1", text)


def _resolution(value: str) -> str | None:
    """Normalize '224 x 224', '224× 224' and the flattened '2242' form to one token."""
    text = _normalized(value).strip()
    match = re.search(r"\b(\d{2,4})\s*[x×*]\s*(\d{2,4})\b", text)
    if match:
        return f"{int(match.group(1))}x{int(match.group(2))}"
    match = re.fullmatch(r"(\d{2,4})\s?2", text)
    if match and 96 <= int(match.group(1)) <= 1024:
        return f"{int(match.group(1))}x{int(match.group(1))}"
    return None


def _crop_mode(text: str) -> str | None:
    match = re.search(rf"\b({_CROP_ALTERNATION})\b", text)
    if not match:
        return None
    token = re.sub(r"\s*[- ]\s*", "-", match.group(1))
    number = re.match(r"(\d+|ten)-(?:crops?|patch(?:es)?)", token)
    if number:
        count = "10" if number.group(1) == "ten" else number.group(1)
        return f"{count}-crop"
    name = token.split("-")[0]
    return "center-crop" if name.startswith("cent") else f"{name}-crop"


def _preprocessing_signature(value: str | None) -> tuple[str | None, str | None]:
    text = _normalized(value)
    return _crop_mode(text), _resolution(text)


def _preprocessing_status(left: str, right: str) -> FieldStatus:
    """Compare evaluation protocol attributes instead of raw wording.

    Both sides must describe the same set of attributes; a missing crop mode or
    input size on one side leaves the condition unconfirmed.
    """
    left_signature = _preprocessing_signature(left)
    right_signature = _preprocessing_signature(right)
    left_crop, left_resolution = left_signature
    right_crop, right_resolution = right_signature
    if left_crop and right_crop and left_crop != right_crop:
        return "mismatch"
    if left_resolution and right_resolution and left_resolution != right_resolution:
        return "mismatch"
    if any(left_signature) or any(right_signature):
        return "aligned" if left_signature == right_signature else "unknown"
    return "aligned" if _normalized(left) == _normalized(right) else "mismatch"


_PERCENT_WORD = re.compile(r"\bpercent(?:age)?s?\b")
_CHECKPOINT_NAME = re.compile(r"[a-z0-9_-]+\.[a-z0-9_-]+")
_MODEL_PATCH = re.compile(r"^(?P<base>.+?)/(?P<patch>\d+)$")
_MODEL_VARIANT = re.compile(r"^(?P<base>.+?)\s*\((?P<variant>[^()]+)\)$")
_MODEL_TAG = re.compile(
    r"\b(?:in1k|in21k|imagenet[- ]?(?:1k|21k)|augreg|fine[- ]?tun(?:e|ed)?|pretrain(?:ed)?)\b",
)


def _unit_token(value: str | None) -> str | None:
    """Return an explicit measurement scale token, ignoring evaluation conventions."""
    text = _normalized(value)
    if "percentage point" in text or text == "pp":
        return "percentage points"
    if "%" in text or _PERCENT_WORD.search(text):
        return "percent"
    if re.search(r"\bfractions?\b", text):
        return "fraction"
    return None


_UNIT_CONVENTION = re.compile(
    r"\b(?:accuracy|acc|error|err|top[- ]?\d+|crop|crops|patch|patches|"
    r"testing|evaluation|protocol|metric|score|loss|miou|iou|precision|recall|f1)\b",
)


def _unit_is_convention(value: str | None) -> bool:
    return _UNIT_CONVENTION.search(_normalized(value)) is not None


def _appears_in_excerpt(value: str, excerpt: str) -> bool:
    normalized = _normalized(value)
    source = _normalized(excerpt)
    if normalized == "%":
        return "%" in source
    return re.search(
        rf"(?<![\w.+-]){re.escape(normalized)}(?![\w+-]|\.\d)", source,
    ) is not None


def _normalized_model(value: str | None) -> str:
    """Normalize model spelling without erasing size, patch or training qualifiers."""
    text = _normalized(value)
    text = re.sub(r"\s*/\s*", "/", text)
    text = re.sub(r"\s*-\s*", "-", text)
    text = re.sub(r"[_]+", "-", text)
    text = re.sub(r"\b(vit|deit|swin|convnext|mobilenet|resnet|efficientnet)-?(v?\d+)\b", r"\1-\2", text)
    text = re.sub(r"\s+", " ", text).strip(" ,;")
    return text


def _model_status(paper: str | None, run: str | None) -> FieldStatus:
    """Compare model identities conservatively.

    Case and separator differences are harmless. A missing patch size, width
    suffix or training tag is ambiguous rather than a conflict. Checkpoint IDs
    alone never establish architecture identity.
    """
    left, right = _normalized_model(paper), _normalized_model(run)
    if not left or not right:
        return "unknown"
    if left == right:
        return "aligned"
    if _CHECKPOINT_NAME.fullmatch(left) or _CHECKPOINT_NAME.fullmatch(right):
        return "unknown"
    # B/16 is a common short form of ViT-B/16 in published result tables.
    if {left, right} == {"b/16", "vit-b/16"}:
        return "aligned"
    left_patch, right_patch = _MODEL_PATCH.match(left), _MODEL_PATCH.match(right)
    left_variant, right_variant = _MODEL_VARIANT.match(left), _MODEL_VARIANT.match(right)
    left_base = left_patch["base"] if left_patch else left_variant["base"] if left_variant else left
    right_base = right_patch["base"] if right_patch else right_variant["base"] if right_variant else right
    if left_base != right_base:
        return "mismatch"
    if bool(left_patch) != bool(right_patch):
        return "unknown"
    if left_patch and right_patch and left_patch["patch"] != right_patch["patch"]:
        return "mismatch"
    if bool(left_variant) != bool(right_variant):
        return "unknown"
    if left_variant and right_variant and left_variant["variant"] != right_variant["variant"]:
        return "mismatch"
    left_tags, right_tags = set(_MODEL_TAG.findall(left)), set(_MODEL_TAG.findall(right))
    if left_tags != right_tags:
        return "unknown" if bool(left_tags) != bool(right_tags) else "mismatch"
    return "mismatch"


def _has_value(evidence: Evidence) -> bool:
    return bool(evidence.value and evidence.value.strip())


def _normalized_metric(value: str | None) -> str:
    """Normalize metric spellings that name the same measured quantity."""
    text = _normalized(value)
    text = re.sub(r"\bacc\b\.?|\bacc\.", "accuracy", text)
    text = re.sub(r"\berr\b\.?|\berr\.", "error", text)
    text = re.sub(r"\btop[- ]?(\d)\b", r"top-\1", text)
    text = re.sub(r"^(?:(?:in-1k|in1k|imagenet(?:-?1k|-?22k)?)\s+)+", "", text)
    text = re.sub(r"\s*/\s*", "/", text)
    return text.strip(" .,;:")


def _metric_top_n(text: str) -> int | None:
    match = re.search(r"\btop-(\d)\b", text)
    return int(match.group(1)) if match else None


def _metric_kind(text: str) -> str | None:
    has_accuracy = "accuracy" in text
    has_error = "error" in text
    if has_accuracy == has_error:
        return None
    return "accuracy" if has_accuracy else "error"


def _metric_term(value: str | None, context: str | None = None) -> str:
    """Resolve a bare 'Top 1' header label only when the source defines it."""
    text = _normalized_metric(value)
    if re.fullmatch(r"top-\d", text) and context:
        kind = _metric_kind(_normalized_metric(context))
        if kind:
            text = f"{text} {kind}"
    return text


def _metric_status(paper: str, run: str) -> FieldStatus:
    if paper == run:
        if re.fullmatch(r"top-\d", paper):
            return "unknown"
        return "aligned"
    paper_top, run_top = _metric_top_n(paper), _metric_top_n(run)
    if paper_top is not None and run_top is not None and paper_top != run_top:
        return "mismatch"
    if (paper_top is None) != (run_top is None):
        # One side names a top-N cut-off and the other does not: not comparable.
        return "unknown"
    # Explicit detection/segmentation columns denote different measurements.
    # Keep additional task and protocol qualifiers subject to the evidence checks.
    column = re.compile(r"\b(?:ap(?:val)?(?:50|75|s|m|l)?|pq|miou)\b")
    paper_columns = {term.replace("val", "") for term in column.findall(paper)}
    run_columns = {term.replace("val", "") for term in column.findall(run)}
    if len(paper_columns) == len(run_columns) == 1 and paper_columns != run_columns:
        return "mismatch"
    if not _metric_kind(paper) or not _metric_kind(run):
        return "unknown"
    return "mismatch"


def metric_compatibility_status(
    paper: str | None, run: str | None,
) -> FieldStatus:
    return _metric_status(_normalized_metric(paper), _normalized_metric(run))


def _comparison_value(key: str | None, value: str | None) -> str:
    if key == "unit":
        return _unit_token(value) or _normalized(value)
    if key == "value":
        return _normalized_value(value)
    if key == "metric":
        return _normalized_metric(value)
    if key == "dataset":
        return _normalized_dataset(value)
    if key == "split":
        return _normalized_split(value)
    return _normalized_value(value)


def _normalized_value(value: str | None) -> str:
    normalized = _normalized(value)
    # A trailing note such as "81.3% (invented value)" does not change the number.
    normalized = re.sub(r"\s*\([^()]*\)\s*$", "", normalized).strip()
    match = re.fullmatch(
        r"([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*(?:%|percent(?:age)?)?",
        normalized,
    )
    if match:
        try:
            number = Decimal(match.group(1))
        except InvalidOperation:
            return normalized
        if number.is_finite():
            return format(number.normalize(), "f")
    return normalized


_TRAINING_TOKEN = r"[a-z][a-z0-9]*(?:[-/][a-z0-9]+)*"


def _pretraining_datasets(value: str | None) -> set[str]:
    """Datasets named as pretraining sources, ignoring a negated mention."""
    text = _normalized(value)
    patterns = (
        rf"\b(?P<dataset>{_TRAINING_TOKEN})\s+pre[- ]?train(?:ed|ing)?\b",
        rf"\bpre[- ]?train(?:ed|ing)?\s+(?:on\s+)?(?P<dataset>{_TRAINING_TOKEN})\b",
    )
    found = set()
    for pattern in patterns:
        for match in re.finditer(pattern, text):
            # `no ImageNet-22K pretraining` states the absence of that condition.
            prefix = text[max(0, match.start() - 32): match.start()]
            if _NEGATED_PRETRAINING.search(prefix):
                continue
            if match.group("dataset") in _PRETRAIN_STOPWORDS:
                continue
            found.add(match.group("dataset"))
    return found


_NEGATED_PRETRAINING = re.compile(
    r"\b(?:no|without|not)\s+(?:[a-z0-9-]+\s+){0,2}$", re.IGNORECASE,
)
# Words that the pattern above can capture around `pre-trained <x>` without naming a dataset.
_PRETRAIN_STOPWORDS = frozenset({
    "model", "models", "network", "networks", "weights", "checkpoint", "checkpoints",
    "followed", "then", "and", "or", "on", "by", "with", "for", "from", "using",
    "the", "a", "an", "is", "are", "was", "were", "image", "images", "dataset",
    "data", "training", "fine", "tuning", "initialization", "scratch", "pre",
})

_PRETRAIN_NEGATION = re.compile(
    r"\b(?:no|without|not)\s+(?:any\s+)?[a-z0-9-]*\s*pre[- ]?train",
)
_FROM_SCRATCH = re.compile(r"\bfrom\s+scratch\b")
_TRAINED_GROUP = re.compile(
    rf"\b(?P<dataset>{_TRAINING_TOKEN})\s+trained\s+models?\b",
)
_DATASET_ONLY = re.compile(rf"\b(?P<dataset>{_TRAINING_TOKEN})\s+only\b")
_ONLY_TRAINED = re.compile(
    rf"\b(?:only\s+trained|trained\s+only)\s+(?:on\s+)?(?:the\s+)?"
    rf"(?P<dataset>{_TRAINING_TOKEN})\b",
)
_DATASET_FROM_SCRATCH = re.compile(
    rf"\b(?P<dataset>{_TRAINING_TOKEN})\s+(?:trained\s+)?from\s+scratch\b",
)
_FROM_SCRATCH_ON = re.compile(
    rf"\bfrom\s+scratch\s+(?:on\s+)?(?:the\s+)?(?P<dataset>{_TRAINING_TOKEN})\b",
)
_TRAINED_DATASET = (
    re.compile(rf"\b(?P<dataset>{_TRAINING_TOKEN})\s+trained\b"),
    _DATASET_ONLY,
    re.compile(rf"\btrained\s+on\s+(?P<dataset>{_TRAINING_TOKEN})\b"),
)
_TRAINING_STOPWORDS = _PRETRAIN_STOPWORDS | {"only", "trained", "fine-tuning"}


def _valid_training_dataset(token: str | None) -> str | None:
    if not token or token in _TRAINING_STOPWORDS:
        return None
    return token


def _trained_dataset(value: str | None) -> str | None:
    """The dataset a side says the model was trained on, when it says so plainly."""
    text = _normalized(value)
    for pattern in _TRAINED_DATASET:
        for match in pattern.finditer(text):
            dataset = _valid_training_dataset(match.group("dataset"))
            if dataset:
                return dataset
    return None


def _explicit_training(value: str | None) -> tuple[set[str], bool]:
    """Datasets tied to an explicit no-pretraining or table-group statement."""
    text = _normalized(value)
    datasets: set[str] = set()
    no_pretraining = bool(_PRETRAIN_NEGATION.search(text) or _FROM_SCRATCH.search(text))
    for pattern in (
        _TRAINED_GROUP, _DATASET_ONLY, _ONLY_TRAINED,
        _DATASET_FROM_SCRATCH, _FROM_SCRATCH_ON,
    ):
        for match in pattern.finditer(text):
            dataset = _valid_training_dataset(match.group("dataset"))
            if dataset:
                datasets.add(dataset)
                no_pretraining = True
                break
    if no_pretraining:
        dataset = _valid_training_dataset(_trained_dataset(text))
        if dataset:
            datasets.add(dataset)
    return datasets, no_pretraining


def _training_status(paper_value: str | None, run_value: str | None) -> FieldStatus:
    paper = _normalized(paper_value)
    run = _normalized(run_value)
    paper_pretraining = _pretraining_datasets(paper)
    run_pretraining = _pretraining_datasets(run)
    paper_trained, paper_no_pretraining = _explicit_training(paper)
    run_trained, run_no_pretraining = _explicit_training(run)

    # Mixed positive and negative claims need attribution to the specific experiment.
    if ((paper_pretraining and paper_no_pretraining) or (run_pretraining and run_no_pretraining)):
        return "unknown"
    if paper == run:
        return "aligned"
    if paper_pretraining and run_pretraining and paper_pretraining.isdisjoint(run_pretraining):
        return "mismatch"
    if paper_pretraining and run_no_pretraining:
        return "mismatch"
    if run_pretraining and paper_no_pretraining:
        return "mismatch"
    if paper_no_pretraining and run_no_pretraining and paper_trained and run_trained:
        return "aligned" if paper_trained == run_trained else "mismatch"
    return "unknown"


def field_status(paper: Evidence, run: Evidence, key: str | None = None) -> FieldStatus:
    """An explicit value and exact source excerpt are required on both sides."""
    for side in (paper, run):
        if (
            not side.value
            or not side.excerpt
            or side.chunk_id is None
            or not _appears_in_excerpt(side.value, side.excerpt)
        ):
            return "unknown"
    paper_value = _comparison_value(key, paper.value)
    run_value = _comparison_value(key, run.value)
    if key == "unit":
        paper_unit, run_unit = _unit_token(paper.value), _unit_token(run.value)
        if paper_unit and run_unit:
            return "aligned" if paper_unit == run_unit else "mismatch"
        if paper_unit or run_unit:
            # One side states a measurement unit and the other only a convention
            # or a metric name; that is not evidence of a conflicting unit.
            return "unknown"
        if _unit_is_convention(paper.value) or _unit_is_convention(run.value):
            return "unknown"
        return "aligned" if _normalized(paper.value) == _normalized(run.value) else "mismatch"
    if key == "dataset" and (not paper_value or not run_value):
        return "unknown"
    if key == "preprocessing":
        return _preprocessing_status(paper.value, run.value)
    if key == "training":
        return _training_status(paper.value, run.value)
    if key == "model":
        return _model_status(paper.value, run.value)
    if paper_value == run_value:
        return "aligned"
    if key == "dataset" and (
        paper_value == "imagenet" and run_value.startswith("imagenet-")
        or run_value == "imagenet" and paper_value.startswith("imagenet-")
    ):
        return "questionable"  # The bare dataset name does not establish its release.
    return "mismatch"


def _side_metric_context(fields: dict[str, Evidence]) -> str:
    """The metric header and a same-chunk unit definition for the same top-N."""
    metric = fields.get("metric")
    if metric is None:
        return ""
    context = metric.excerpt or ""
    unit = fields.get("unit")
    if (
        unit is None
        or metric.chunk_id is None
        or unit.chunk_id != metric.chunk_id
        or not unit.excerpt
    ):
        return context
    top_n = _metric_top_n(_normalized_metric(metric.value))
    if top_n is not None and re.search(
        rf"\btop[- ]?{top_n}\b", _normalized(unit.excerpt),
    ):
        return f"{context} {unit.excerpt}".strip()
    return context


def _metric_field_status(paper: dict[str, Evidence], run: dict[str, Evidence]) -> FieldStatus:
    """Metric status, resolving a bare 'Top 1' header against its own side's definition."""
    if field_status(
        paper.get("metric", Evidence()), run.get("metric", Evidence()), "metric",
    ) == "unknown":
        return "unknown"
    return _metric_status(
        _metric_term(paper.get("metric", Evidence()).value, _side_metric_context(paper)),
        _metric_term(run.get("metric", Evidence()).value, _side_metric_context(run)),
    )


_VALUE_PERCENT = re.compile(
    r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?\s*"
    r"(?:%|\bpercent(?:age)?s?\b)",
    re.IGNORECASE,
)


def _percent_unit_evidence(evidence: Evidence) -> Evidence | None:
    if (
        not evidence.value
        or not evidence.excerpt
        or evidence.chunk_id is None
        or not _appears_in_excerpt(evidence.value, evidence.excerpt)
        or _unit_token(evidence.value) != "percent"
    ):
        return None
    match = _VALUE_PERCENT.search(evidence.value)
    if match is None:
        return None
    snippet = match.group(0)
    if not _appears_in_excerpt(snippet, evidence.excerpt):
        return None
    if "%" in snippet:
        return Evidence("%", snippet, evidence.chunk_id)
    word = _PERCENT_WORD.search(_normalized(snippet))
    if word is None:
        return None
    return Evidence(word.group(0), snippet, evidence.chunk_id)


def _inferred_percent_evidence(
    unit_paper: Evidence, unit_run: Evidence,
    value_paper: Evidence, value_run: Evidence,
) -> tuple[Evidence, Evidence] | None:
    if _has_value(unit_paper) or _has_value(unit_run):
        return None
    inferred_paper = _percent_unit_evidence(value_paper)
    inferred_run = _percent_unit_evidence(value_run)
    if inferred_paper is None or inferred_run is None:
        return None
    return inferred_paper, inferred_run


def reconcile_fields(fields: list[ComparedField]) -> list[ComparedField]:
    """Recompute every field status and the metric/unit dependencies in place.

    Numbers are only comparable behind the same measured quantity and scale: unless
    both the metric and unit are confirmed aligned, the value stays unknown. Both the
    extraction and review paths go through here, so a saved edit cannot bypass the
    rule or leave an older derived status stale.
    """
    paper = {field.key: field.paper for field in fields}
    run = {field.key: field.run for field in fields}
    unit_field = next((field for field in fields if field.key == "unit"), None)
    metric_status = _metric_field_status(paper, run)
    unit_paper = paper.get("unit", Evidence())
    unit_run = run.get("unit", Evidence())
    unit_status = field_status(unit_paper, unit_run, "unit")
    if unit_status == "unknown" and unit_field is not None:
        inferred = _inferred_percent_evidence(
            unit_paper, unit_run,
            paper.get("value", Evidence()), run.get("value", Evidence()),
        )
        if inferred is not None:
            inferred_status = field_status(inferred[0], inferred[1], "unit")
            if inferred_status == "aligned":
                unit_field.paper, unit_field.run = inferred
                unit_status = inferred_status
    for field in fields:
        if field.key == "metric":
            field.status = metric_status
        elif field.key == "unit":
            field.status = unit_status
        elif field.key == "value":
            field.status = (
                field_status(field.paper, field.run, "value")
                if metric_status == "aligned" and unit_status == "aligned"
                else "unknown"
            )
        else:
            field.status = field_status(field.paper, field.run, field.key)
    return fields


def build_fields(paper: dict[str, Evidence], run: dict[str, Evidence]) -> list[ComparedField]:
    return reconcile_fields([
        ComparedField(
            key=key, label=label,
            paper=paper.get(key, Evidence()),
            run=run.get(key, Evidence()),
            status=field_status(paper.get(key, Evidence()), run.get(key, Evidence()), key),
        )
        for key, label in FIELD_LABELS.items()
    ])


_EXTRA_KEY = re.compile(r"^[a-z][a-z0-9_]{0,39}$")
_EXTRA_LABEL = re.compile(r"^[^\x00-\x1f]{1,80}$")


def normalize_extra_key(key: str | None) -> str:
    value = (key or "").strip().casefold()
    value = re.sub(r"[^a-z0-9]+", "_", value).strip("_")
    if not value or not value[0].isalpha():
        value = f"condition_{value}" if value else ""
    return value[:40] if _EXTRA_KEY.fullmatch(value[:40]) else ""


def build_extra_conditions(
    paper: EvidenceMap | dict[str, Evidence],
    run: EvidenceMap | dict[str, Evidence],
) -> list[ExtraCondition]:
    paper_items = (
        paper.extra_conditions if isinstance(paper, EvidenceMap) else []
    )
    run_items = run.extra_conditions if isinstance(run, EvidenceMap) else []
    paper_by_key: dict[str, ExtraConditionCandidate] = {}
    run_by_key: dict[str, ExtraConditionCandidate] = {}
    order: list[str] = []
    for target, items in ((paper_by_key, paper_items), (run_by_key, run_items)):
        for item in items:
            key = normalize_extra_key(item.key)
            if not key or key in FIELD_LABELS or key in target:
                continue
            target[key] = item
            if key not in order:
                order.append(key)
    conditions: list[ExtraCondition] = []
    for key in order:
        left = paper_by_key.get(key)
        right = run_by_key.get(key)
        paper_evidence = left.evidence if left else Evidence()
        run_evidence = right.evidence if right else Evidence()
        label = (left or right).label.strip() if (left or right) else key
        if not label or not _EXTRA_LABEL.fullmatch(label):
            label = key
        scopes = [
            scope for scope in (
                (left.scope if left else "").strip(),
                (right.scope if right else "").strip(),
            ) if scope
        ]
        scope = "；".join(dict.fromkeys(scopes))
        conditions.append(ExtraCondition(
            key=key,
            label=label,
            paper=paper_evidence,
            run=run_evidence,
            status=field_status(paper_evidence, run_evidence, key),
            scope=scope,
        ))
    return conditions


def read_extra_conditions(rows: list[dict] | None) -> list[ExtraCondition]:
    conditions: list[ExtraCondition] = []
    for row in rows or []:
        key = normalize_extra_key(str(row.get("key") or ""))
        if not key:
            continue
        paper = dict(row.get("paper") or {})
        run = dict(row.get("run") or {})
        if not paper.get("source_type"):
            paper["source_type"] = "legacy"
        if not run.get("source_type"):
            run["source_type"] = "legacy"
        conditions.append(ExtraCondition(
            key=key,
            label=str(row.get("label") or key)[:80],
            paper=Evidence(**paper),
            run=Evidence(**run),
            status=row.get("status", "unknown"),
            review_status=row.get("review_status", "pending"),
            note=str(row.get("note") or "")[:1000],
            scope=str(row.get("scope") or "")[:300],
        ))
    return conditions


def extra_condition_dicts(conditions: list[ExtraCondition]) -> list[dict]:
    return [asdict(item) for item in conditions]


_REASON_LABELS: dict[str, str] = {
    **FIELD_LABELS,
    "preprocessing": "评估方式或预处理",
    "metric": "指标名称或定义",
}


def _display_value(value: str | None) -> str:
    return " ".join((value or "").split())


def _conflict_message(key: str, field: ComparedField | None, same_value: bool) -> str:
    label = _REASON_LABELS[key]
    prefix = "报告数值相同，" if same_value else ""
    if field is None:
        return f"{prefix}{label}不同"
    paper_value = _display_value(field.paper.value)
    run_value = _display_value(field.run.value)
    if paper_value and run_value:
        return f"{prefix}{label}不同（论文：{paper_value}；运行：{run_value}）"
    return f"{prefix}{label}不同"


def _missing_message(
    key: str, field: ComparedField | None, by_key: dict[str, ComparedField],
) -> str:
    label = _REASON_LABELS[key]
    paper_present = field is not None and _has_value(field.paper)
    run_present = field is not None and _has_value(field.run)
    if key == "value" and paper_present and run_present:
        metric = by_key.get("metric")
        unit = by_key.get("unit")
        if (
            metric is None
            or metric.status != "aligned"
            or unit is None
            or unit.status != "aligned"
        ):
            return "指标、单位或数值尺度尚未确认一致，无法比较数值"
        return "指标数值依据不足，无法确认一致"
    if not paper_present and not run_present:
        return f"双方均缺少{label}依据"
    if not paper_present:
        return f"论文缺少{label}依据"
    if not run_present:
        return f"运行摘要缺少{label}依据"
    return f"{label}依据不足，无法确认一致"


_CORE_CONDITIONS = (
    "dataset", "split", "model", "training", "preprocessing", "metric", "unit",
)


def _decimal_parts(value: str | None) -> tuple[Decimal | None, str | None, int]:
    """Return the first finite number, its source spelling, and display precision."""
    normalized = _normalized(value)
    normalized = re.sub(r"\s*\([^()]*\)\s*$", "", normalized)
    match = re.search(r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?", normalized)
    if match is None:
        return None, None, 0
    raw = match.group(0)
    try:
        number = Decimal(raw)
    except InvalidOperation:
        return None, None, 0
    if not number.is_finite():
        return None, None, 0
    precision = len(raw.split(".", 1)[1].split("e", 1)[0]) if "." in raw else 0
    return number, raw, precision


def _metric_direction(value: str | None) -> str:
    kind = _metric_kind(_normalized_metric(value))
    if kind == "accuracy":
        return "higher_is_better"
    if kind == "error":
        return "lower_is_better"
    return "unknown"


def _numeric_summary(
    fields: list[ComparedField], status: ComparabilityStatus,
) -> dict:
    """Describe the raw values and a separately-scoped arithmetic difference."""
    by_key = {field.key: field for field in fields}
    paper_field = by_key.get("value")
    paper_raw = paper_field.paper.value if paper_field else None
    run_raw = paper_field.run.value if paper_field else None
    paper_number, _, paper_precision = _decimal_parts(paper_raw)
    run_number, _, run_precision = _decimal_parts(run_raw)
    metric = by_key.get("metric")
    unit_field = by_key.get("unit")
    unit = _unit_token(unit_field.paper.value if unit_field else None) or _unit_token(
        unit_field.run.value if unit_field else None,
    )
    if unit is None and "%" in (paper_raw or "") + (run_raw or ""):
        unit = "percent"
    metric_value = (
        metric.paper.value if metric and _has_value(metric.paper) else
        metric.run.value if metric and _has_value(metric.run) else None
    )
    delta = None
    delta_unit = None
    note = ""
    if paper_number is not None and run_number is not None:
        precision = max(paper_precision, run_precision)
        difference = run_number - paper_number
        delta = f"{'+' if difference > 0 else ''}{difference:.{precision}f}"
        if unit == "percent":
            delta_unit = "percentage_points"
        elif unit:
            delta_unit = unit
        if paper_precision == 1 and run_precision > 1:
            note = "论文仅保留一位小数，差值可能受舍入影响。"
    mode = "none"
    if delta is not None and status in {"comparable", "questionable"}:
        mode = "direct" if status == "comparable" else "reference"
    elif status == "comparable" and delta is None:
        note = note or "缺少任一侧结果值，无法计算差值。"
    return {
        "paper_value": paper_raw,
        "run_value": run_raw,
        "unit": unit,
        "metric_direction": _metric_direction(metric_value),
        "delta": delta if mode != "none" else None,
        "delta_unit": delta_unit if mode != "none" else None,
        "mode": mode,
        "note": note,
    }


def assess_comparability(
    fields: list[ComparedField], *, require_version: bool = False,
    require_seed: bool = False, target_missing: bool = False,
    extra_conditions: list[ExtraCondition] | None = None,
) -> dict:
    """Summarize conditions in four levels and compute numeric difference separately.

    Core conditions are dataset, split, model, training, preprocessing, metric and
    unit. Version is critical only when requested or reported; seed is critical only
    for a requested same-seed replication. A result-value difference does not turn a
    condition comparison into a conflict.
    """
    by_key = {field.key: field for field in fields}
    metric = by_key.get("metric")
    unit = by_key.get("unit")
    value = by_key.get("value")
    same_value = bool(
        metric is not None
        and metric.status == "aligned"
        and unit is not None
        and unit.status == "aligned"
        and value is not None
        and value.status == "aligned"
        and field_status(value.paper, value.run, "value") == "aligned"
    )
    conflicts: list[dict] = []
    missing: list[dict] = []
    uncertain: list[dict] = []

    for key in _CORE_CONDITIONS:
        field = by_key.get(key)
        status = field.status if field is not None else "unknown"
        if status == "aligned":
            continue
        if status == "mismatch":
            conflicts.append({
                "field": key,
                "kind": "conflict",
                "message": _conflict_message(key, field, same_value),
            })
        else:
            missing.append({
                "field": key,
                "kind": "missing",
                "message": _missing_message(key, field, by_key),
            })

    if target_missing:
        missing.append({
            "field": "value",
            "kind": "missing",
            "message": "论文侧尚未核实唯一的目标结果。请检查指定表格中的行、指标列和限定条件。",
        })

    version = by_key.get("version")
    version_reported = bool(
        version is not None and (_has_value(version.paper) or _has_value(version.run)),
    )
    if require_version or version_reported:
        status = version.status if version is not None else "unknown"
        if status == "mismatch" and require_version:
            conflicts.append({
                "field": "version", "kind": "conflict",
                "message": _conflict_message("version", version, same_value),
            })
        elif status == "mismatch":
            uncertain.append({
                "field": "version", "kind": "uncertain",
                "message": "数据集版本不同，但本次未指定版本；只能保留为次要疑点。",
            })
        elif status == "unknown":
            item = {
                "field": "version",
                "kind": "missing" if require_version else "uncertain",
                "message": _missing_message("version", version, by_key)
                if require_version else "已报告数据集版本，但尚未确认两侧一致。",
            }
            (missing if require_version else uncertain).append(item)

    seed = by_key.get("seed")
    seed_reported = bool(seed is not None and (_has_value(seed.paper) or _has_value(seed.run)))
    if require_seed or seed_reported:
        status = seed.status if seed is not None else "unknown"
        if status == "mismatch" and require_seed:
            conflicts.append({
                "field": "seed", "kind": "conflict",
                "message": _conflict_message("seed", seed, same_value),
            })
        elif status == "mismatch":
            uncertain.append({
                "field": "seed", "kind": "uncertain",
                "message": "随机种子不同，但本次未要求同种子复验。",
            })
        elif status == "unknown":
            item = {
                "field": "seed",
                "kind": "missing" if require_seed else "uncertain",
                "message": _missing_message("seed", seed, by_key)
                if require_seed else "随机种子信息尚未确认。",
            }
            (missing if require_seed else uncertain).append(item)

    reasons = conflicts + missing + uncertain
    if conflicts:
        status: ComparabilityStatus = "conflict"
    elif missing:
        status = "insufficient"
    elif uncertain:
        status = "questionable"
    else:
        status = "comparable"
    assessment = {
        "status": status,
        "reasons": reasons,
        "numeric": _numeric_summary(fields, status),
    }
    if extra_conditions:
        pending = [
            item for item in extra_conditions
            if item.status != "aligned" or item.review_status != "confirmed"
        ]
        names = "、".join(item.label for item in pending[:6])
        if len(pending) > 6:
            names += f"等 {len(pending)} 项"
        assessment["coverage"] = {
            "scope": "general_conditions",
            "complete": not pending,
            "pending_conditions": [item.key for item in pending],
            "message": (
                "" if not pending
                else f"以下结论仅覆盖通用条件，另有任务条件待确认：{names}"
            ),
        }
    return assessment


def update_field(
    item: ComparedField, paper_value: str | None, run_value: str | None,
    review_status: ReviewStatus, note: str, *,
    paper_evidence: Evidence | None = None,
    run_evidence: Evidence | None = None,
    replace_values: bool = False,
) -> ComparedField:
    if review_status not in {"pending", "confirmed", "unresolved"}:
        raise ValueError("复核状态无效")
    if len(note) > 1000:
        raise ValueError("复核备注不能超过 1000 字")
    if replace_values:
        paper_final = paper_value.strip() or None if paper_value is not None else None
        run_final = run_value.strip() or None if run_value is not None else None
    else:
        paper_final = paper_value.strip() or None if paper_value is not None else item.paper.value
        run_final = run_value.strip() or None if run_value is not None else item.run.value
    paper = replace(
        item.paper if paper_evidence is None else paper_evidence,
        value=paper_final,
    )
    run = replace(
        item.run if run_evidence is None else run_evidence,
        value=run_final,
    )
    return ComparedField(
        key=item.key, label=item.label, paper=paper, run=run,
        status=field_status(paper, run, item.key), review_status=review_status, note=note,
    )


def update_extra_condition(
    item: ExtraCondition, paper_value: str | None, run_value: str | None,
    review_status: ReviewStatus, note: str, *,
    paper_evidence: Evidence | None = None,
    run_evidence: Evidence | None = None,
    label: str | None = None,
    scope: str | None = None,
    replace_values: bool = False,
) -> ExtraCondition:
    if review_status not in {"pending", "confirmed", "unresolved"}:
        raise ValueError("复核状态无效")
    if len(note) > 1000:
        raise ValueError("任务条件备注不能超过 1000 字")
    if replace_values:
        paper_final = paper_value.strip() or None if paper_value is not None else None
        run_final = run_value.strip() or None if run_value is not None else None
    else:
        paper_final = paper_value.strip() or None if paper_value is not None else item.paper.value
        run_final = run_value.strip() or None if run_value is not None else item.run.value
    paper = replace(
        item.paper if paper_evidence is None else paper_evidence,
        value=paper_final,
    )
    run = replace(
        item.run if run_evidence is None else run_evidence,
        value=run_final,
    )
    final_label = (label if label is not None else item.label).strip()
    if not final_label or len(final_label) > 80:
        raise ValueError("任务条件名称应包含 1 至 80 个字符")
    final_scope = (scope if scope is not None else item.scope).strip()
    if len(final_scope) > 300:
        raise ValueError("任务条件适用范围不能超过 300 字")
    return ExtraCondition(
        key=item.key, label=final_label, paper=paper, run=run,
        status=field_status(paper, run, item.key), review_status=review_status,
        note=note, scope=final_scope,
    )


def read_fields(rows: list[dict]) -> list[ComparedField]:
    def evidence(row: dict) -> Evidence:
        payload = dict(row)
        if not payload.get("source_type"):
            payload["source_type"] = "legacy"
        return Evidence(**payload)

    fields = [
        ComparedField(
            key=row["key"], label=row["label"],
            paper=evidence(row["paper"]), run=evidence(row["run"]),
            status=row["status"], review_status=row["review_status"], note=row["note"],
        )
        for row in rows
    ]
    for field in fields:
        if (
            field.status == "unknown"
            and field.key == "dataset"
            and field_status(field.paper, field.run, field.key) == "questionable"
        ):
            field.status = "questionable"
    return fields


def field_dicts(fields: list[ComparedField]) -> list[dict]:
    return [asdict(item) for item in fields]


def confirm_fields(
    fields: list[ComparedField], extra_conditions: list[ExtraCondition] | None = None,
) -> None:
    if any(item.review_status == "pending" for item in fields) or any(
        item.review_status == "pending" for item in (extra_conditions or [])
    ):
        raise ComparisonConflict("还有内容尚未检查，请逐项确认或标记为未解决后再保存")

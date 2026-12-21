"""Regression coverage for the UC08 assessment policy."""

import pytest

from app.domain.comparison import (
    Evidence,
    assess_comparability,
    build_fields,
    field_status,
    source_contains_excerpt,
)


def evidence(value: str, source: int) -> Evidence:
    return Evidence(value, f"Reported: {value}", source)


def compared(**changes):
    report = {
        "dataset": "ImageNet", "split": "validation", "model": "ResNet-50",
        "training": "ImageNet-1K only", "preprocessing": "10-crop testing",
        "metric": "top-1 error", "unit": "%", "value": "22.85%",
    }
    run = report | changes
    fields = build_fields(
        {key: evidence(value, 1) for key, value in report.items()},
        {key: evidence(value, 2) for key, value in run.items() if value is not None},
    )
    return fields, {field.key: field for field in fields}


def test_different_values_can_be_compared_when_conditions_align():
    fields, by_key = compared(value="22.90%")
    assert by_key["value"].status == "mismatch"
    assessment = assess_comparability(fields)
    assert assessment["status"] == "comparable"
    assert assessment["reasons"] == []
    assert assessment["numeric"] == {
        "paper_value": "22.85%",
        "run_value": "22.90%",
        "unit": "percent",
        "metric_direction": "lower_is_better",
        "delta": "+0.05",
        "delta_unit": "percentage_points",
        "mode": "direct",
        "note": "",
    }


def test_equal_score_preserves_split_conflict_and_explains_missing_training():
    fields, by_key = compared(split="test", training=None)
    assessment = assess_comparability(fields)
    assert by_key["value"].status == "aligned"
    assert assessment["status"] == "conflict"
    conflict, missing = assessment["reasons"]
    assert (conflict["field"], conflict["kind"]) == ("split", "conflict")
    assert all(text in conflict["message"] for text in ("数值相同", "validation", "test"))
    assert (missing["field"], missing["kind"]) == ("training", "missing")


@pytest.mark.parametrize("changes", [
    {"metric": "Top 1"},
    {"metric": "top-5 error"},
    {"unit": None},
    {"unit": "fraction", "value": "0.2285"},
    {"unit": "top-1 error"},
])
def test_missing_or_conflicting_metric_and_scale_prevent_value_comparison(changes):
    _, by_key = compared(**changes)
    value = by_key["value"]
    assert value.status == "unknown"
    assert value.paper.value == "22.85%"
    assert value.run.value == changes.get("value", "22.85%")


@pytest.mark.parametrize(("paper", "run", "status"), [
    ("22.85%", "22.70%", "aligned"),
    ("22.85", "22.85%", "unknown"),
])
def test_verified_percent_suffix_can_supply_unit(paper, run, status):
    fields = build_fields({"value": evidence(paper, 1)}, {"value": evidence(run, 2)})
    unit = next(field for field in fields if field.key == "unit")
    assert unit.status == status
    if status == "aligned":
        assert (unit.paper.excerpt, unit.run.excerpt) == (paper, run)


def test_version_is_optional_until_required_or_reported_and_seed_is_supplementary():
    fields, _ = compared(seed="123")
    assessment = assess_comparability(fields)
    assert assessment["status"] == "questionable"
    assert (assessment["reasons"][0]["field"], assessment["reasons"][0]["kind"]) == (
        "seed", "uncertain",
    )
    needed = assess_comparability(fields, require_version=True)
    assert needed["status"] == "insufficient"
    assert needed["reasons"][0]["field"] == "version"
    fields, _ = compared(version="ILSVRC-2012")
    assert assess_comparability(fields)["reasons"][0]["field"] == "version"


def test_secondary_conditions_only_lower_a_fully_aligned_record_to_questionable():
    fields, _ = compared(version="ILSVRC-2012", seed="42")
    assessment = assess_comparability(fields)
    assert assessment["status"] == "questionable"
    assert {item["field"] for item in assessment["reasons"]} == {"version", "seed"}
    assert all(item["kind"] == "uncertain" for item in assessment["reasons"])

    required = assess_comparability(fields, require_seed=True)
    assert required["status"] == "insufficient"
    assert any(item["field"] == "seed" and item["kind"] == "missing" for item in required["reasons"])

    base, _ = compared()
    version_fields = build_fields(
        {"version": evidence("ILSVRC-2012", 1)},
        {"version": evidence("ILSVRC-2010", 2)},
    )
    seed_fields = build_fields(
        {"seed": evidence("42", 1)},
        {"seed": evidence("7", 2)},
    )
    mismatched = [
        version_fields[1] if field.key == "version"
        else seed_fields[6] if field.key == "seed"
        else field
        for field in base
    ]
    optional = assess_comparability(mismatched)
    assert optional["status"] == "questionable"
    assert all(item["kind"] == "uncertain" for item in optional["reasons"])
    assert assess_comparability(mismatched, require_version=True, require_seed=True)["status"] == "conflict"


def test_target_missing_is_insufficient_even_without_value_status():
    fields, _ = compared()
    assessment = assess_comparability(fields, target_missing=True)
    assert assessment["status"] == "insufficient"
    assert any(item["field"] == "value" and item["kind"] == "missing" for item in assessment["reasons"])


def test_numeric_delta_keeps_precision_and_notes_paper_rounding():
    fields, _ = compared(value="78.880%")
    fields = [
        field if field.key != "value" else field.__class__(
            key="value", label="指标数值",
            paper=Evidence("78.9%", "Reported: 78.9%", 1),
            run=Evidence("78.880%", "Reported: 78.880%", 2),
            status="mismatch",
        )
        for field in fields
    ]
    assessment = assess_comparability(fields)
    assert assessment["numeric"]["delta"] == "-0.020"
    assert assessment["numeric"]["mode"] == "direct"
    assert "舍入" in assessment["numeric"]["note"]


def test_source_contains_excerpt_handles_pdf_line_wrap_at_excerpt_boundary():
    assert source_contains_excerpt(
        "when pre-trained on Im-\nageNet, ImageNet-21k or JFT300M",
        "when pre-trained on Im-",
    )
    assert source_contains_excerpt(
        "comparison for dif-\nferent networks",
        "comparison for dif-",
    )
    assert not source_contains_excerpt("unrelated text", "Im-")
    assert not source_contains_excerpt("image results", "Im-")


@pytest.mark.parametrize(("key", "paper", "run", "expected"), [
    ("model", "ConvNeXt-T", "convnext_tiny.fb_in22k_ft_in1k", "unknown"),
    ("model", "ViT-B/16", "B/16", "aligned"),
    ("model", "DeiT-S", "DeiT-S/16", "unknown"),
    ("model", "DeiT-S/16", "DeiT-S/8", "mismatch"),
    ("model", "MambaOut-Tiny", "mambaout_tiny.in1k", "unknown"),
    ("model", "MobileNetV2", "MobileNetV2 (1.4)", "unknown"),
    ("dataset", "ImageNet", "ImageNet-1K", "questionable"),
    ("dataset", "ImageNet-21K", "ImageNet-1K", "mismatch"),
    ("dataset", "ImageNet1K", "ImageNet-1K", "aligned"),
    ("training", "trained on ImageNet-1K", "ImageNet-22K pretraining", "unknown"),
    ("training", "ImageNet-1K trained models", "ImageNet-22K pretraining", "mismatch"),
    ("training", "ImageNet-1K trained models", "ImageNet-1K only; no ImageNet-22K pretraining", "aligned"),
    ("training", "ImageNet-22K pre-trained models; no ImageNet-22K pretraining",
     "ImageNet-22K pre-trained models", "unknown"),
])
def test_comparison_distinguishes_reported_differences_from_unresolved_conditions(key, paper, run, expected):
    assert field_status(evidence(paper, 1), evidence(run, 2), key) == expected

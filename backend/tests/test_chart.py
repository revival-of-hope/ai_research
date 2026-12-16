"""Deterministic chart pairing and overlay policy checks."""

import pytest

from app.domain.chart import (
    build_chart_view,
    parse_number,
    validate_chart_paper_evidence,
    validate_chart_series,
)


def _series(**changes):
    series = {
        "paper": {
            "metric": "top-1 accuracy",
            "unit": "%",
            "x_axis": "model",
            "x_source": "论文 Table 1",
            "rows": [
                {"model": "MambaOut-Femto", "x": 1.2, "value": 78.9, "raw_value": "78.9"},
                {"model": "MambaOut-Tiny", "x": 4.5, "value": 82.7, "raw_value": "82.7"},
                {"model": "MambaOut-Small", "x": 9.0, "value": 84.1, "raw_value": "84.1"},
                {"model": "MambaOut-Base", "x": 15.8, "value": 84.2, "raw_value": "84.2"},
            ],
        },
        "run": {
            "metric": "top-1 accuracy",
            "unit": "%",
            "x_axis": "model",
            "x_source": "CSV",
            "rows": [
                {"model": "MambaOut-Base", "x": None, "value": 84.194, "raw_value": "84.194"},
                {"model": "MambaOut-Tiny", "x": None, "value": 82.742, "raw_value": "82.742"},
                {"model": "MambaOut-Femto", "x": None, "value": 78.88, "raw_value": "78.880"},
            ],
        },
        "axis_mode": "model",
        "axis_confirmed": True,
        "unit_confirmed": True,
        "borrow_paper_macs": False,
        "notes": "",
    }
    series.update(changes)
    return series


def _fields(preprocessing="aligned", unit="aligned", paper_preprocessing="2242"):
    return [
        {
            "key": "preprocessing",
            "status": preprocessing,
            "paper": {"value": paper_preprocessing},
        },
        {"key": "unit", "status": unit},
    ]


def test_chart_pairs_by_model_name_and_leaves_missing_points_blank():
    view = build_chart_view(_series(), {"status": "comparable"}, _fields())
    assert [point["model"] for point in view["points"]] == [
        "MambaOut-Femto", "MambaOut-Tiny", "MambaOut-Small", "MambaOut-Base",
    ]
    by_model = {point["model"]: point for point in view["points"]}
    assert by_model["MambaOut-Small"]["missing_run"] is True
    assert by_model["MambaOut-Small"]["run_value"] is None
    assert by_model["MambaOut-Small"]["delta"] is None
    assert by_model["MambaOut-Tiny"]["delta_text"] == "+0.042"
    assert view["overlay_allowed"] is True
    assert view["delta_mode"] == "direct"


def test_chart_rejects_duplicate_pairing_keys_and_invalid_numbers():
    series = _series()
    series["run"]["rows"].append(
        {"model": "mambaout_tiny", "x": None, "value": 82.7, "raw_value": "82.7"},
    )
    with pytest.raises(ValueError, match="配对键重复"):
        validate_chart_series(series, {"status": "comparable"}, _fields())
    assert parse_number("82.742%") == 82.742
    with pytest.raises(ValueError, match="数值格式无效"):
        parse_number("82.7x")


def test_chart_blocks_overlay_on_condition_or_axis_conflicts():
    conflict = build_chart_view(
        _series(), {"status": "conflict", "reasons": [
            {"field": "preprocessing", "kind": "conflict", "message": "分辨率不同"},
        ]}, _fields(preprocessing="mismatch"),
    )
    assert conflict["overlay_allowed"] is False
    assert conflict["delta_mode"] == "none"
    assert "分辨率" in conflict["block_reason"]
    assert conflict["points"][0]["delta"] is None
    assert conflict["points"][0]["delta_text"] == ""

    unconfirmed = build_chart_view(
        _series(axis_confirmed=False), {"status": "comparable"}, _fields(),
    )
    assert unconfirmed["overlay_allowed"] is False
    assert "横轴" in unconfirmed["block_reason"]

    with pytest.raises(ValueError, match="分辨率"):
        validate_chart_series(
            _series(axis_mode="macs_g", borrow_paper_macs=True),
            {"status": "conflict"},
            _fields(preprocessing="mismatch"),
        )


def test_chart_checks_each_csv_resolution_before_borrowing_paper_macs():
    matching = _series(axis_mode="macs_g", borrow_paper_macs=True)
    for row in matching["run"]["rows"]:
        row["raw_row"] = {"img_size": "224"}
    validate_chart_series(matching, {"status": "comparable"}, _fields())
    assert build_chart_view(
        matching, {"status": "comparable"}, _fields(),
    )["points"][0]["run_x_source"] == "论文目标表 MACs"

    different = _series(axis_mode="macs_g", borrow_paper_macs=True)
    for row in different["run"]["rows"]:
        row["raw_row"] = {"img_size": "288"}
    with pytest.raises(ValueError, match="分辨率"):
        validate_chart_series(different, {"status": "comparable"}, _fields())
    blocked = build_chart_view(different, {"status": "comparable"}, _fields())
    assert blocked["overlay_allowed"] is False
    assert "分辨率" in blocked["block_reason"]

    missing = _series(axis_mode="macs_g", borrow_paper_macs=True)
    for row in missing["run"]["rows"]:
        row["raw_row"] = {"model": row["model"]}
    with pytest.raises(ValueError, match="缺少分辨率"):
        validate_chart_series(missing, {"status": "comparable"}, _fields())


def test_chart_rejects_tampered_auto_paper_rows():
    series = _series()
    row = series["paper"]["rows"][0]
    row.update({
        "source_type": "auto",
        "chunk_id": 1,
        "source_excerpt": "MambaOut-Femto Conv 7 1.2 78.9",
        "model": "MambaOut-Femto",
        "x": 1.2,
        "value": 99.9,
        "raw_value": "99.9",
    })
    with pytest.raises(ValueError, match="数值"):
        validate_chart_paper_evidence(series, [{
            "id": 1,
            "content": "MambaOut-Femto Conv 7 1.2 78.9",
        }])

    row["value"] = 78.9
    row["raw_value"] = "78.9"
    validate_chart_paper_evidence(series, [{
        "id": 1,
        "content": "MambaOut-Femto Conv 7 1.2 78.9",
    }])


def test_questionable_conditions_show_reference_delta_only():
    view = build_chart_view(_series(), {"status": "questionable"}, _fields())
    assert view["overlay_allowed"] is True
    assert view["delta_mode"] == "reference"


def test_chart_blocks_overlay_when_no_run_row_matches_paper_models():
    series = _series()
    series["run"]["rows"] = [
        {"model": str(epoch), "x": epoch, "value": 70.0 + epoch * 0.01, "raw_value": "70.000"}
        for epoch in range(4)
    ]
    view = build_chart_view(series, {"status": "comparable"}, _fields())
    assert view["overlay_allowed"] is False
    assert view["delta_mode"] == "none"
    assert "没有可配对" in view["block_reason"]
    assert all(point["missing_run"] for point in view["points"])
    assert view["unmatched_run"] == ["0", "1", "2", "3"]

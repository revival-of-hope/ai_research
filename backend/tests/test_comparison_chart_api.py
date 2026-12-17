"""Chart comparison API, validation and read-only behavior."""

import base64

import fitz
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine

from app.core.db import get_session
from app.domain.comparison import Evidence
from app.main import app

PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII="
)


@pytest.fixture
def client_db(monkeypatch, tmp_path):
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool,
    )

    @event.listens_for(engine, "connect")
    def enable_fk(connection, _):
        connection.execute("PRAGMA foreign_keys=ON")

    SQLModel.metadata.create_all(engine)
    monkeypatch.setattr("app.main.ensure_admin", lambda: None)
    monkeypatch.setattr("app.core.config.settings.upload_dir", tmp_path / "uploads")

    def sessions():
        with Session(engine) as session:
            yield session

    app.dependency_overrides[get_session] = sessions
    with TestClient(app) as client:
        yield client, engine
    app.dependency_overrides.clear()
    engine.dispose()


def _register(client):
    response = client.post(
        "/api/auth/register", json={"email": "chart@example.com", "password": "passphrase-123"},
    )
    assert response.status_code == 201, response.text


def _provider(client):
    response = client.post("/api/account/providers", json={
        "name": "Chart", "base_url": "https://models.example.com/v1",
        "model": "comparison-model", "api_key": "placeholder-test-key",
    })
    assert response.status_code == 201, response.text
    return response.json()["id"]


def _upload(client, name, data, content_type="text/markdown"):
    response = client.post(
        "/api/documents", files={"upload": (name, data, content_type)},
    )
    assert response.status_code == 201, response.text
    assert response.json()["status"] == "ready"
    return response.json()["id"]


def _create_comparison(
    client, monkeypatch, *, paper_preprocessing="224x224", run_preprocessing="224x224",
):
    _register(client)
    provider = _provider(client)
    paper_text = (
        "Dataset: ImageNet\nSplit: validation\nModel: MambaOut-Femto\n"
        "Training: ImageNet-1K only\nPreprocessing: "
        f"{paper_preprocessing}\nMetric: top-1 accuracy\nUnit: %\nValue: 78.9%\n"
        "MambaOut-Femto 1.2 78.9\n"
    )
    run_text = (
        "Dataset: ImageNet\nSplit: validation\nModel: MambaOut-Femto\n"
        "Training: ImageNet-1K only\nPreprocessing: "
        f"{run_preprocessing}\nMetric: top-1 accuracy\nUnit: %\nValue: 78.880%\n"
    )
    paper = _upload(client, "paper.md", paper_text.encode())
    run = _upload(client, "run.md", run_text.encode())

    async def extract(_, source, metric):
        chunk = source["chunks"][0]
        values = {
            "dataset": "ImageNet",
            "split": "validation",
            "model": "MambaOut-Femto",
            "training": "ImageNet-1K only",
            "preprocessing": paper_preprocessing if source["id"] == paper else run_preprocessing,
            "metric": "top-1 accuracy",
            "unit": "%",
            "value": "78.9%" if source["id"] == paper else "78.880%",
        }
        return {key: Evidence(value, chunk["content"], chunk["id"]) for key, value in values.items()}

    monkeypatch.setattr("app.api.comparisons.extract_evidence", extract)
    response = client.post("/api/research/comparisons", json={
        "paper_document_id": paper,
        "run_document_id": run,
        "provider_id": provider,
        "metric": "top-1 accuracy",
    })
    assert response.status_code == 201, response.text
    return response.json()


def _series(**changes):
    series = {
        "paper": {
            "metric": "top-1 accuracy", "unit": "%", "x_axis": "model",
            "x_source": "论文 Table 1",
            "rows": [{
                "model": "MambaOut-Femto", "x": 1.2, "value": 78.9, "raw_value": "78.9",
                "unit": "%", "source_excerpt": "MambaOut-Femto 1.2 78.9",
                "chunk_id": 1, "source_type": "auto",
            }],
        },
        "run": {
            "metric": "top-1 accuracy", "unit": "%", "x_axis": "model", "x_source": "CSV",
            "rows": [{
                "model": "MambaOut-Femto", "x": None, "value": 78.88, "raw_value": "78.880",
                "unit": "%", "raw_row": {"model": "MambaOut-Femto", "top1_pct": "78.880"},
                "source_line": 2,
            }],
        },
        "axis_mode": "model", "axis_confirmed": True, "unit_confirmed": True,
        "borrow_paper_macs": False, "notes": "",
    }
    series.update(changes)
    return series


def test_chart_csv_image_and_series_round_trip(client_db, monkeypatch):
    client, _ = client_db
    comparison = _create_comparison(client, monkeypatch)
    comparison_id = comparison["id"]

    csv_response = client.post(
        f"/api/research/comparisons/{comparison_id}/chart/run-csv",
        files={"upload": ("timm.csv", b"model,top1_pct\nMambaOut-Femto,78.880\n", "text/csv")},
    )
    assert csv_response.status_code == 200, csv_response.text
    assert csv_response.json()["columns"] == ["model", "top1_pct"]

    image_response = client.post(
        f"/api/research/comparisons/{comparison_id}/chart/run-image",
        files={"upload": ("timm.png", PNG_1X1, "image/png")},
    )
    assert image_response.status_code == 200, image_response.text
    stored_name = image_response.json()["stored_name"]
    preview = client.get(
        f"/api/research/comparisons/{comparison_id}/chart/run-image?stored_name={stored_name}",
    )
    assert preview.status_code == 200
    assert preview.content == PNG_1X1

    saved = client.put(f"/api/research/comparisons/{comparison_id}/chart", json={
        "images": {
            "paper": {"figure_label": "Figure 1(b)", "note": "论文原图"},
            "run": {"filename": "timm.png", "stored_name": stored_name, "note": "timm 图"},
        },
        "series": _series(),
    })
    assert saved.status_code == 200, saved.text
    view = saved.json()["chart"]["view"]
    assert view["overlay_allowed"] is True
    assert view["delta_mode"] == "direct"
    assert view["points"][0]["delta_text"] == "-0.020"
    assert view["rounding_note"]

    image = client.get(f"/api/research/comparisons/{comparison_id}/chart/run-image")
    assert image.status_code == 200
    assert image.content == PNG_1X1

    reopened = client.get(f"/api/research/comparisons/{comparison_id}")
    assert reopened.status_code == 200
    assert reopened.json()["chart"]["view"]["points"][0]["delta_text"] == "-0.020"
    assert reopened.json()["chart"]["images"]["run"]["filename"] == "timm.png"

    duplicate = _series()
    duplicate["run"]["rows"].append(dict(duplicate["run"]["rows"][0]))
    rejected = client.put(
        f"/api/research/comparisons/{comparison_id}/chart", json={"series": duplicate},
    )
    assert rejected.status_code == 422
    assert "配对键重复" in rejected.json()["detail"]


def test_chart_rejects_borrowed_macs_when_resolution_conflicts(client_db, monkeypatch):
    client, _ = client_db
    comparison = _create_comparison(
        client, monkeypatch, paper_preprocessing="224x224", run_preprocessing="288x288",
    )
    response = client.put(f"/api/research/comparisons/{comparison['id']}/chart", json={
        "series": _series(
            axis_mode="macs_g", borrow_paper_macs=True, axis_confirmed=True, unit_confirmed=True,
        ),
    })
    assert response.status_code == 422
    assert "分辨率" in response.json()["detail"]


def test_chart_checks_csv_rows_before_borrowing_paper_macs(client_db, monkeypatch):
    client, _ = client_db
    comparison = _create_comparison(client, monkeypatch)
    series = _series(
        axis_mode="macs_g", borrow_paper_macs=True, axis_confirmed=True, unit_confirmed=True,
    )
    series["run"]["rows"][0]["raw_row"]["img_size"] = "288"
    response = client.put(
        f"/api/research/comparisons/{comparison['id']}/chart", json={"series": series},
    )
    assert response.status_code == 422
    assert "分辨率" in response.json()["detail"]


def test_chart_rejects_tampered_auto_paper_value(client_db, monkeypatch):
    client, _ = client_db
    comparison = _create_comparison(client, monkeypatch)
    series = _series()
    series["paper"]["rows"][0].update({"value": 99.9, "raw_value": "99.9"})
    response = client.put(
        f"/api/research/comparisons/{comparison['id']}/chart", json={"series": series},
    )
    assert response.status_code == 422
    assert "数值" in response.json()["detail"]


def test_chart_paper_page_is_owned_and_rendered(client_db, monkeypatch):
    client, _ = client_db
    _register(client)
    provider = _provider(client)
    document = fitz.open()
    page = document.new_page()
    page.insert_text((72, 72), "Table 1. ImageNet")
    pdf = document.tobytes()
    document.close()
    paper = _upload(client, "paper.pdf", pdf, "application/pdf")
    run = _upload(client, "run.md", b"Run summary")

    async def extract(_, source, metric):
        chunk = source["chunks"][0]
        values = {
            "dataset": "ImageNet", "split": "validation", "model": "ResNet-50",
            "training": "ImageNet-1K only", "preprocessing": "224x224",
            "metric": "top-1 accuracy", "unit": "%", "value": "76.3%",
        }
        return {key: Evidence(value, value, chunk["id"]) for key, value in values.items()}

    monkeypatch.setattr("app.api.comparisons.extract_evidence", extract)
    response = client.post("/api/research/comparisons", json={
        "paper_document_id": paper, "run_document_id": run,
        "provider_id": provider, "metric": "top-1 accuracy",
    })
    assert response.status_code == 201, response.text
    comparison_id = response.json()["id"]
    page_response = client.get(f"/api/research/comparisons/{comparison_id}/chart/paper-page?page=1")
    assert page_response.status_code == 200
    assert page_response.content.startswith(b"\x89PNG\r\n\x1a\n")
    out_of_range = client.get(f"/api/research/comparisons/{comparison_id}/chart/paper-page?page=2")
    assert out_of_range.status_code == 422


def test_confirmed_comparison_chart_is_read_only(client_db, monkeypatch):
    client, _ = client_db
    comparison = _create_comparison(client, monkeypatch)
    updates = [{
        "key": field["key"],
        "paper_value": field["paper"]["value"],
        "run_value": field["run"]["value"],
        "review_status": "confirmed",
        "note": "",
    } for field in comparison["fields"]]
    confirmed = client.patch(f"/api/research/comparisons/{comparison['id']}", json={
        "updates": updates, "confirm": True,
    })
    assert confirmed.status_code == 200, confirmed.text
    response = client.put(
        f"/api/research/comparisons/{comparison['id']}/chart", json={"series": _series()},
    )
    assert response.status_code == 409

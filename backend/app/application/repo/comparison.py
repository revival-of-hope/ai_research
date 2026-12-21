"""Repository interface for comparison snapshots and selected source content."""

from __future__ import annotations

from pathlib import Path
from typing import Protocol

from app.domain.research import ProviderConfig


class ComparisonRepository(Protocol):
    def prepare(
        self, user_id: int, paper_id: int, run_id: int, provider_id: int, metric: str,
        target: dict | None = None,
        paper_document_ids: tuple[int, ...] | list[int] | None = None,
        run_document_ids: tuple[int, ...] | list[int] | None = None,
    ) -> tuple[ProviderConfig, dict, dict]: ...
    def materials(
        self, user_id: int, paper_id: int, run_id: int,
        paper_document_ids: tuple[int, ...] | list[int] | None,
        run_document_ids: tuple[int, ...] | list[int] | None,
    ) -> list[dict]: ...
    def list(self, user_id: int) -> list[dict]: ...
    def get(self, user_id: int, comparison_id: int) -> dict: ...
    def evidence(
        self, user_id: int, comparison_id: int, side: str, key: str,
        document_id: int | None = None,
    ) -> dict: ...
    def source_chunks(
        self, user_id: int, comparison_id: int, side: str, query: str | None,
        document_id: int | None = None,
    ) -> list[dict]: ...
    def validate_source_reference(
        self, user_id: int, comparison_id: int, side: str,
        chunk_id: int, excerpt: str, document_id: int | None = None,
    ) -> int: ...
    def paper_review_chunks(
        self, user_id: int, comparison_id: int, chunk_id: int,
        document_id: int | None = None,
    ) -> list[dict]: ...
    def get_for_update(self, user_id: int, comparison_id: int) -> dict: ...
    def source_for_record(
        self, user_id: int, comparison_id: int, side: str,
    ) -> dict: ...
    def create(
        self, user_id: int, paper: dict, run: dict, provider_id: int, metric: str,
        fields: list[dict], target: dict | None, comparability: dict,
        materials: list[dict] | None = None,
        extra_conditions: list[dict] | None = None,
    ) -> dict: ...
    def set_materials(
        self, user_id: int, comparison_id: int, materials: list[dict],
    ) -> dict: ...
    def update(
        self, user_id: int, comparison_id: int, fields: list[dict], status: str,
        comparability: dict,
        *, materials: list[dict] | None = None,
        extra_conditions: list[dict] | None = None,
        expected_revision: int | None = None,
    ) -> dict: ...
    def update_chart(
        self, user_id: int, comparison_id: int, chart: dict | None,
        expected_revision: int | None = None,
    ) -> dict: ...
    def chart_document_paths(
        self, user_id: int, comparison_id: int,
    ) -> tuple[Path | None, Path | None]: ...
    def paper_document_path(
        self, user_id: int, comparison_id: int, document_id: int | None = None,
    ) -> Path: ...
    def document_chunks(
        self, user_id: int, comparison_id: int, side: str,
        document_id: int | None = None,
    ) -> list[dict]: ...


class ChartFiles(Protocol):
    def render_pdf_page(self, path: Path, page_number: int) -> bytes: ...
    def validate_pdf_page(self, path: Path, page_number: int) -> None: ...
    def save_image(
        self, comparison_id: int, filename: str, content_type: str, data: bytes,
    ) -> dict: ...
    def read_image(self, comparison_id: int, stored_name: str) -> tuple[bytes, str]: ...
    def validate_saved_image(self, comparison_id: int, stored_name: str) -> None: ...

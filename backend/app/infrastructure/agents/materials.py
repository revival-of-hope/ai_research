"""Short-lived read access to the materials approved for one research run."""

from __future__ import annotations

from pathlib import Path

from pypdf import PdfReader
from pypdf.errors import PdfReadError
from sqlmodel import Session, select

from app.domain.comparison import source_contains_excerpt
from app.infrastructure.search.retrieval import search_material_chunks
from app.models.documents import DocumentChunk, SourceDocument


class MaterialBackend:
    """Read-only bridge used by research tools outside the request transaction."""

    def __init__(self, bind=None):
        self._bind = bind

    def search_chunks(
        self, user_id: int, document_ids: list[int], query: str, limit: int = 8,
    ) -> list[dict]:
        if self._bind is None:
            return []
        with Session(self._bind) as session:
            return search_material_chunks(session, user_id, document_ids, query, limit)

    def read_chunk(
        self,
        user_id: int,
        document_id: int,
        chunk_id: int,
        *,
        radius: int = 2,
    ) -> dict | None:
        if self._bind is None:
            return None
        with Session(self._bind) as session:
            document = session.exec(
                select(SourceDocument).where(
                    SourceDocument.id == document_id,
                    SourceDocument.user_id == user_id,
                    SourceDocument.status == "ready",
                )
            ).first()
            if document is None:
                return None
            chunk = session.exec(
                select(DocumentChunk).where(
                    DocumentChunk.id == chunk_id,
                    DocumentChunk.document_id == document.id,
                )
            ).first()
            if chunk is None:
                return None
            neighbors = session.exec(
                select(DocumentChunk)
                .where(
                    DocumentChunk.document_id == document.id,
                    DocumentChunk.ordinal.between(
                        chunk.ordinal - max(0, radius), chunk.ordinal + max(0, radius)
                    ),
                )
                .order_by(DocumentChunk.ordinal, DocumentChunk.id)
            ).all()
            return {
                "document_id": int(document.id),
                "filename": document.filename,
                "stored_path": document.stored_path,
                "chunk_id": int(chunk.id),
                "ordinal": int(chunk.ordinal),
                "content": chunk.content,
                "neighbors": [
                    {
                        "chunk_id": int(row.id),
                        "ordinal": int(row.ordinal),
                        "content": row.content,
                    }
                    for row in neighbors
                ],
            }


def reliable_page_number(stored_path: str | None, excerpt: str | None) -> int | None:
    """Return a 1-based PDF page only when the excerpt occurs on one page."""
    if not stored_path or not excerpt or Path(stored_path).suffix.lower() != ".pdf":
        return None
    try:
        matches = [
            index
            for index, page in enumerate(PdfReader(stored_path).pages, start=1)
            if source_contains_excerpt(page.extract_text() or "", excerpt)
        ]
    except (OSError, ValueError, PdfReadError):
        return None
    return matches[0] if len(matches) == 1 else None

"""Comparison SQL operations, source selection and tenant checks."""

from __future__ import annotations

import re
from pathlib import Path

from pypdf import PdfReader
from pypdf.errors import PdfReadError
from sqlmodel import Session, select

from app.domain.comparison import (
    ComparisonConflict,
    ComparisonNotFound,
    normalize_source_text,
    source_contains_excerpt,
)
from app.domain.paper_target import evidence_location, rank_paper_chunks
from app.domain.research import DocumentNotFound, ProviderConfig
from app.infrastructure.repo.resources import resolve_provider, selected_documents
from app.models.accounts import utcnow
from app.models.comparison import ComparisonRecord
from app.models.conversations import Conversation
from app.models.documents import DocumentChunk, SourceDocument


def _verified_pdf_page(path: str, excerpt: str | None) -> int | None:
    """Return a 1-based page only when a literal excerpt occurs on one PDF page."""
    if not excerpt or Path(path).suffix.lower() != ".pdf":
        return None
    try:
        matches = [
            index
            for index, page in enumerate(PdfReader(path).pages, start=1)
            if source_contains_excerpt(page.extract_text() or "", excerpt)
        ]
    except (OSError, ValueError, PdfReadError):
        return None
    return matches[0] if len(matches) == 1 else None


def _unique_ids(values: tuple[int, ...] | list[int] | None) -> list[int]:
    result = list(dict.fromkeys(int(value) for value in (values or [])))
    if any(value <= 0 for value in result):
        raise DocumentNotFound("补充资料 ID 无效")
    return result


def _material_role(filename: str, side: str) -> str:
    name = Path(filename).name.casefold()
    suffix = Path(name).suffix
    if side == "paper":
        if "appendix" in name or "附录" in name:
            return "appendix"
        if "supplement" in name or "补充" in name or re.search(
            r"(?:^|[._-])supp(?:[._-]|$)", name,
        ):
            return "supplement"
        return "paper_supplement"
    if suffix in {".json", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf"}:
        return "config"
    if suffix == ".csv":
        return "csv"
    if suffix == ".log" or "log" in name:
        return "log"
    return "run_supplement"


def _document_meta(
    document: SourceDocument, side: str, *, primary: bool = False,
) -> dict:
    return {
        "document_id": int(document.id),
        "filename": document.filename,
        "side": side,
        "role": "primary" if primary else _material_role(document.filename, side),
        "primary": primary,
    }


def _candidate_chunk(
    chunk: DocumentChunk, document: SourceDocument | None = None, *,
    side: str = "paper", primary: bool = True,
) -> dict:
    data = {
        "id": int(chunk.id),
        "ordinal": chunk.ordinal,
        "content": chunk.content[:3000],
    }
    if document is not None:
        data.update({
            "document_id": int(document.id),
            "filename": document.filename,
            "role": "primary" if primary else _material_role(document.filename, side),
            "primary": primary,
        })
    return data


def _source_chunk(chunk: dict) -> dict:
    result = {key: value for key, value in chunk.items() if key != "id"}
    result["chunk_id"] = chunk["id"]
    return result


def _locator_fields(location: dict[str, str]) -> dict[str, str]:
    return {
        "section": location.get("section", ""),
        "table_label": location.get("table", ""),
        "figure_label": location.get("figure", ""),
    }


class SqlComparisonRepository:
    def __init__(self, session: Session):
        self.session = session

    def _owned(
        self, user_id: int, comparison_id: int, *, for_update: bool = False,
    ) -> ComparisonRecord:
        statement = select(ComparisonRecord).where(
            ComparisonRecord.id == comparison_id,
            ComparisonRecord.user_id == user_id,
        )
        if for_update:
            statement = statement.with_for_update().execution_options(populate_existing=True)
        record = self.session.exec(statement).first()
        if record is None:
            raise ComparisonNotFound("核验记录不存在")
        return record

    def _candidate(
        self, document: SourceDocument, metric: str, side: str = "paper",
        target: dict | None = None, *, limit: int = 12, primary: bool = True,
    ) -> dict:
        chunks = self.session.exec(
            select(DocumentChunk)
            .where(DocumentChunk.document_id == document.id)
            .order_by(DocumentChunk.ordinal)
        ).all()
        by_id = {chunk.id: chunk for chunk in chunks}
        hints = (target or {}) if side == "paper" else {}
        chosen = [
            by_id[chunk_id]
            for chunk_id, _ in rank_paper_chunks(
                [(int(chunk.id), chunk.content) for chunk in chunks], metric,
                hints.get("model"), hints.get("table"), hints.get("qualifier"),
                limit=limit,
            )
        ]
        meta = _document_meta(document, side, primary=primary)
        return {
            "id": document.id,
            "filename": document.filename,
            "side": side,
            "primary": primary,
            "role": meta["role"],
            "documents": [meta],
            "ranked_chunk_ids": [chunk.id for chunk in chosen],
            "chunks": [
                _candidate_chunk(chunk, document, side=side, primary=primary)
                for chunk in sorted(chosen, key=lambda item: item.ordinal)
            ],
        }

    def _candidate_group(
        self, documents: list[SourceDocument], metric: str, side: str,
        target: dict | None = None,
    ) -> dict:
        sources = [
            self._candidate(
                document, metric, side, target,
                limit=12 if index == 0 else 8,
                primary=index == 0,
            )
            for index, document in enumerate(documents)
        ]
        primary = sources[0]
        return {
            **primary,
            "documents": [
                item for source in sources for item in source["documents"]
            ],
            "ranked_chunk_ids": [
                chunk_id for source in sources for chunk_id in source["ranked_chunk_ids"]
            ],
            "chunks": [
                chunk for source in sources for chunk in source["chunks"]
            ],
        }

    @staticmethod
    def _validate_extra_ids(
        paper_id: int, run_id: int,
        paper_document_ids: tuple[int, ...] | list[int] | None,
        run_document_ids: tuple[int, ...] | list[int] | None,
    ) -> tuple[list[int], list[int]]:
        paper_extra = _unique_ids(paper_document_ids)
        run_extra = _unique_ids(run_document_ids)
        if paper_id in paper_extra or run_id in run_extra:
            raise ValueError("补充资料数组只能包含主资料之外的额外文件")
        if paper_id == run_id:
            raise DocumentNotFound("请选择两份不同、本人所有且已就绪的资料")
        if len({paper_id, run_id, *paper_extra, *run_extra}) != (
            2 + len(paper_extra) + len(run_extra)
        ):
            raise ValueError("同一份资料不能同时作为主资料或挂在核验两侧")
        return paper_extra, run_extra

    def _selected_side_documents(
        self, user_id: int, primary_id: int, extra_ids: list[int],
    ) -> list[SourceDocument]:
        by_id = selected_documents(self.session, user_id, (primary_id, *extra_ids))
        return [by_id[document_id] for document_id in (primary_id, *extra_ids)]

    def materials(
        self, user_id: int, paper_id: int, run_id: int,
        paper_document_ids: tuple[int, ...] | list[int] | None,
        run_document_ids: tuple[int, ...] | list[int] | None,
    ) -> list[dict]:
        paper_extra, run_extra = self._validate_extra_ids(
            paper_id, run_id, paper_document_ids, run_document_ids,
        )
        selected = selected_documents(
            self.session, user_id, (paper_id, run_id, *paper_extra, *run_extra),
        )
        return [
            {
                "document_id": int(selected[document_id].id),
                "filename": selected[document_id].filename,
                "side": side,
                "role": _material_role(selected[document_id].filename, side),
            }
            for side, document_ids in (
                ("paper", paper_extra), ("run", run_extra),
            )
            for document_id in document_ids
        ]

    def prepare(
        self, user_id: int, paper_id: int, run_id: int, provider_id: int, metric: str,
        target: dict | None = None, paper_document_ids: tuple[int, ...] | list[int] | None = None,
        run_document_ids: tuple[int, ...] | list[int] | None = None,
    ) -> tuple[ProviderConfig, dict, dict]:
        paper_extra, run_extra = self._validate_extra_ids(
            paper_id, run_id, paper_document_ids, run_document_ids,
        )
        paper_documents = self._selected_side_documents(user_id, paper_id, paper_extra)
        run_documents = self._selected_side_documents(user_id, run_id, run_extra)
        config = resolve_provider(self.session, user_id, provider_id)
        paper = self._candidate_group(paper_documents, metric, "paper", target)
        run = self._candidate_group(run_documents, metric, "run")
        if not paper["chunks"] or not run["chunks"]:
            raise DocumentNotFound("所选资料缺少可检索的文本片段")
        return config, paper, run

    @staticmethod
    def _material_ids(record: ComparisonRecord, side: str) -> list[int]:
        return [
            int(item["document_id"])
            for item in (record.materials or [])
            if item.get("side") == side and item.get("document_id") is not None
        ]

    def _record_side_ids(self, record: ComparisonRecord, side: str) -> list[int]:
        primary = (
            record.paper_document_id if side == "paper" else record.run_document_id
        )
        return [int(primary), *self._material_ids(record, side)]

    @staticmethod
    def _role_for(
        record: ComparisonRecord, side: str, document_id: int,
    ) -> str:
        if document_id == (
            record.paper_document_id if side == "paper" else record.run_document_id
        ):
            return "primary"
        return next((
            str(item.get("role") or "supplement")
            for item in (record.materials or [])
            if item.get("side") == side and int(item.get("document_id", 0)) == document_id
        ), "supplement")

    def _enrich_source_chunks(
        self, items: list[dict], documents: list[SourceDocument],
        side: str, primary_id: int,
    ) -> list[dict]:
        documents_by_id = {int(document.id): document for document in documents}
        chunks_by_document: dict[int, list[dict]] = {}
        for document in documents:
            rows = self.session.exec(
                select(DocumentChunk)
                .where(DocumentChunk.document_id == document.id)
                .order_by(DocumentChunk.ordinal)
            ).all()
            chunks_by_document[int(document.id)] = [
                _candidate_chunk(
                    row, document, side=side,
                    primary=int(document.id) == primary_id,
                )
                for row in rows
            ]
        for item in items:
            document_id = item.get("document_id")
            if document_id is None:
                continue
            document = documents_by_id.get(int(document_id))
            if document is None:
                continue
            location = evidence_location(
                chunks_by_document.get(int(document_id), []),
                int(item["chunk_id"]),
            )
            if item.get("filename"):
                location["filename"] = str(item["filename"])
            if item.get("role"):
                location["role"] = str(item["role"])
            item.update({
                "location": location,
                **_locator_fields(location),
                "page_number": _verified_pdf_page(
                    document.stored_path, str(item.get("content") or "")[:300],
                ),
            })
        return items

    def list(self, user_id: int) -> list[dict]:
        rows = self.session.exec(
            select(ComparisonRecord)
            .where(ComparisonRecord.user_id == user_id)
            .order_by(ComparisonRecord.created_at.desc(), ComparisonRecord.id.desc())
        ).all()
        return [
            {
                "id": row.id, "metric": row.metric, "paper_name": row.paper_name,
                "conversation_id": row.conversation_id,
                "target": row.target,
                "run_name": row.run_name, "status": row.status,
                "revision": row.revision,
                "paper_document_ids": self._material_ids(row, "paper"),
                "run_document_ids": self._material_ids(row, "run"),
                "created_at": row.created_at,
            }
            for row in rows
        ]

    def get(self, user_id: int, comparison_id: int) -> dict:
        return self._owned(user_id, comparison_id).model_dump()

    def evidence(
        self, user_id: int, comparison_id: int, side: str, key: str,
        document_id: int | None = None,
    ) -> dict:
        record = self._owned(user_id, comparison_id)
        if side not in {"paper", "run"}:
            raise ComparisonNotFound("证据来源不存在")
        item = next((
            row for row in [*(record.fields or []), *(record.extra_conditions or [])]
            if row.get("key") == key
        ), None)
        if item is None:
            raise ComparisonNotFound("这一项没有可查看的原文")
        evidence = item.get(side) or {}
        selected = evidence
        if document_id is not None:
            evidence_document = evidence.get("document_id") or (
                record.paper_document_id if side == "paper" else record.run_document_id
            )
            if int(evidence_document) == document_id and evidence.get("chunk_id") is not None:
                selected = evidence
            else:
                selected = next((
                    ref for ref in (evidence.get("supporting_refs") or [])
                    if ref.get("document_id") == document_id and ref.get("chunk_id") is not None
                ), {})
                if not selected:
                    raise ComparisonNotFound("该字段没有指定资料的关联依据")
        if selected.get("chunk_id") is None:
            raise ComparisonNotFound("这一项没有可查看的原文")
        resolved_document_id = selected.get("document_id") or (
            record.paper_document_id if side == "paper" else record.run_document_id
        )
        document = self.session.exec(
            select(SourceDocument).where(
                SourceDocument.id == resolved_document_id,
                SourceDocument.user_id == user_id,
            )
        ).first()
        if document is None:
            raise ComparisonNotFound("来源资料已删除，保存的原文摘录仍可查看")
        chunk = self.session.exec(
            select(DocumentChunk).where(
                DocumentChunk.id == selected["chunk_id"],
                DocumentChunk.document_id == document.id,
            )
        ).first()
        if chunk is None:
            raise ComparisonNotFound("来源片段已不存在，请依据保存的摘录复核")
        all_rows = self.session.exec(
            select(DocumentChunk)
            .where(DocumentChunk.document_id == document.id)
            .order_by(DocumentChunk.ordinal)
        ).all()
        all_chunks = [
            _candidate_chunk(
                row, document, side=side,
                primary=int(document.id) == (
                    record.paper_document_id if side == "paper"
                    else record.run_document_id
                ),
            )
            for row in all_rows
        ]
        derived = evidence_location(all_chunks, chunk.id)
        location = {
            **{
                key: derived[key]
                for key in ("filename", "role")
                if key in derived
            },
            **(selected.get("location") or {}),
        }
        return {
            "document_id": int(document.id),
            "filename": document.filename,
            "role": self._role_for(record, side, int(document.id)),
            "chunk_id": chunk.id,
            "ordinal": chunk.ordinal,
            "content": chunk.content,
            "page_number": _verified_pdf_page(
                document.stored_path, selected.get("excerpt"),
            ),
            **_locator_fields(location),
            "location": location,
            "scope": selected.get("scope") or "",
        }

    def source_chunks(
        self, user_id: int, comparison_id: int, side: str, query: str | None,
        document_id: int | None = None,
    ) -> list[dict]:
        record = self._owned(user_id, comparison_id)
        if side not in {"paper", "run"}:
            raise ComparisonNotFound("证据来源不存在")
        allowed_ids = self._record_side_ids(record, side)
        if document_id is not None:
            if document_id not in allowed_ids:
                raise ComparisonNotFound("所选资料不在此核验的关联范围内")
            allowed_ids = [document_id]
        by_id = selected_documents(self.session, user_id, tuple(allowed_ids))
        documents = [by_id[item] for item in allowed_ids]

        if query is None or not query.strip():
            result: list[dict] = []
            for index, document in enumerate(documents):
                result.extend(self._candidate(
                    document, record.metric, side, record.target,
                    primary=index == 0 and document_id is None,
                )["chunks"])
            return self._enrich_source_chunks(
                [_source_chunk(chunk) for chunk in result], documents,
                side,
                int(
                    record.paper_document_id if side == "paper"
                    else record.run_document_id
                ),
            )

        normalized_query = normalize_source_text(query)
        terms = tuple(dict.fromkeys(
            re.findall(r"[a-z0-9]+(?:-[a-z0-9]+)*|[\u3400-\u9fff]+", normalized_query)
        ))
        ranked: list[tuple[int, int, dict]] = []
        for document_index, document in enumerate(documents):
            rows = self.session.exec(
                select(DocumentChunk)
                .where(DocumentChunk.document_id == document.id)
                .order_by(DocumentChunk.ordinal)
            ).all()
            for row in rows:
                content = normalize_source_text(row.content)
                score = (
                    20 * int(normalized_query in content)
                    + sum(min(content.count(term), 6) for term in terms)
                )
                if score > 0:
                    ranked.append((
                        score, -document_index,
                        {
                            **_candidate_chunk(
                                row, document, side=side,
                                primary=document.id == (
                                    record.paper_document_id
                                    if side == "paper" else record.run_document_id
                                ),
                            ),
                            "content": row.content[:3000],
                        },
                    ))
        ranked.sort(key=lambda item: (-item[0], -item[1], item[2]["ordinal"]))
        return self._enrich_source_chunks(
            [_source_chunk(item[2]) for item in ranked[:12]], documents,
            side,
            int(
                record.paper_document_id if side == "paper"
                else record.run_document_id
            ),
        )

    def validate_source_reference(
        self, user_id: int, comparison_id: int, side: str,
        chunk_id: int, excerpt: str, document_id: int | None = None,
    ) -> int:
        record = self._owned(user_id, comparison_id)
        if side not in {"paper", "run"}:
            raise ComparisonNotFound("证据来源不存在")
        if not excerpt.strip():
            raise ValueError("原文摘录不能为空")
        allowed_ids = self._record_side_ids(record, side)
        if document_id is not None and document_id not in allowed_ids:
            raise ValueError("证据来源不在本次核验该侧已关联的资料范围内")
        by_id = selected_documents(self.session, user_id, tuple(allowed_ids))
        candidate_documents = [
            by_id[item] for item in allowed_ids
            if document_id is None or item == document_id
        ]
        if not candidate_documents:
            raise ValueError("请选择本次核验所用资料中的有效原文")
        statement = select(DocumentChunk).where(
            DocumentChunk.id == chunk_id,
            DocumentChunk.document_id.in_(
                [int(document.id) for document in candidate_documents]
            ),
        )
        chunk = self.session.exec(statement).first()
        if chunk is None:
            raise ValueError("请选择本次核验所用资料中的原文")
        if not source_contains_excerpt(chunk.content, excerpt):
            raise ValueError("原文摘录必须能在所选文本片段中核实")
        return int(chunk.document_id)

    def paper_review_chunks(
        self, user_id: int, comparison_id: int, chunk_id: int,
        document_id: int | None = None,
    ) -> list[dict]:
        record = self._owned(user_id, comparison_id)
        allowed_ids = self._record_side_ids(record, "paper")
        if document_id is not None and document_id not in allowed_ids:
            raise ValueError("所选资料不在本次核验的论文侧范围内")
        by_id = selected_documents(self.session, user_id, tuple(allowed_ids))
        selected = self.session.get(DocumentChunk, chunk_id)
        if selected is None or int(selected.document_id) not in allowed_ids:
            raise ValueError("请选择本次核验所用论文中的原文")
        if document_id is not None and int(selected.document_id) != document_id:
            raise ValueError("所选原文不属于指定资料")
        document = by_id[int(selected.document_id)]
        nearby = self.session.exec(
            select(DocumentChunk)
            .where(
                DocumentChunk.document_id == document.id,
                DocumentChunk.ordinal.between(selected.ordinal - 2, selected.ordinal + 2),
            )
            .order_by(DocumentChunk.ordinal)
        ).all()
        primary = document.id == record.paper_document_id
        return [
            _candidate_chunk(chunk, document, side="paper", primary=primary)
            for chunk in nearby
        ]

    def get_for_update(self, user_id: int, comparison_id: int) -> dict:
        return self._owned(user_id, comparison_id, for_update=True).model_dump()

    def source_for_record(
        self, user_id: int, comparison_id: int, side: str,
    ) -> dict:
        record = self._owned(user_id, comparison_id)
        if side not in {"paper", "run"}:
            raise ComparisonNotFound("证据来源不存在")
        by_id = selected_documents(
            self.session, user_id, tuple(self._record_side_ids(record, side)),
        )
        documents = [
            by_id[document_id] for document_id in self._record_side_ids(record, side)
        ]
        return self._candidate_group(documents, record.metric, side, record.target)

    def create(
        self, user_id: int, paper: dict, run: dict,
        provider_id: int, metric: str, fields: list[dict], target: dict | None,
        comparability: dict, materials: list[dict] | None = None,
        extra_conditions: list[dict] | None = None,
    ) -> dict:
        conversation = Conversation(
            user_id=user_id, title=_comparison_title(metric, target, run["filename"]),
        )
        self.session.add(conversation)
        self.session.flush()
        record = ComparisonRecord(
            user_id=user_id,
            conversation_id=int(conversation.id),
            paper_document_id=paper["id"],
            run_document_id=run["id"],
            paper_name=paper["filename"],
            run_name=run["filename"],
            provider_id=provider_id,
            metric=metric,
            fields=fields,
            target=target,
            comparability=comparability,
            chart=None,
            materials=materials or [],
            extra_conditions=extra_conditions or [],
            revision=1,
        )
        self.session.add(record)
        self.session.flush()
        return record.model_dump()

    def set_materials(
        self, user_id: int, comparison_id: int, materials: list[dict],
    ) -> dict:
        record = self._owned(user_id, comparison_id, for_update=True)
        record.materials = materials
        self.session.add(record)
        self.session.flush()
        return record.model_dump()

    def update(
        self, user_id: int, comparison_id: int, fields: list[dict], status: str,
        comparability: dict, *, materials: list[dict] | None = None,
        extra_conditions: list[dict] | None = None,
        expected_revision: int | None = None,
    ) -> dict:
        record = self._owned(user_id, comparison_id, for_update=True)
        current_revision = int(record.revision or 1)
        if expected_revision is not None and current_revision != expected_revision:
            raise ComparisonConflict(
                f"核验记录已更新（当前版本 {current_revision}），请刷新后重试"
            )
        record.fields = fields
        record.status = status
        record.comparability = comparability
        if materials is not None:
            record.materials = materials
        if extra_conditions is not None:
            record.extra_conditions = extra_conditions
        record.revision = current_revision + 1
        self.session.add(record)
        conversation = self.session.get(Conversation, record.conversation_id)
        if conversation is not None:
            conversation.updated_at = utcnow()
            self.session.add(conversation)
        self.session.flush()
        return record.model_dump()

    def update_chart(
        self, user_id: int, comparison_id: int, chart: dict | None,
        expected_revision: int | None = None,
    ) -> dict:
        record = self._owned(user_id, comparison_id, for_update=True)
        current_revision = int(record.revision or 1)
        if expected_revision is not None and current_revision != expected_revision:
            raise ComparisonConflict(
                f"核验记录已更新（当前版本 {current_revision}），请刷新后重试"
            )
        record.chart = chart
        record.revision = current_revision + 1
        self.session.add(record)
        conversation = self.session.get(Conversation, record.conversation_id)
        if conversation is not None:
            conversation.updated_at = utcnow()
            self.session.add(conversation)
        self.session.flush()
        return record.model_dump()

    def chart_document_paths(
        self, user_id: int, comparison_id: int,
    ) -> tuple[Path | None, Path | None]:
        record = self._owned(user_id, comparison_id)
        rows = self.session.exec(
            select(SourceDocument).where(
                SourceDocument.user_id == user_id,
                SourceDocument.id.in_((record.paper_document_id, record.run_document_id)),
            )
        ).all()
        by_id = {row.id: row for row in rows}
        paper = by_id.get(record.paper_document_id)
        run = by_id.get(record.run_document_id)
        return (
            Path(paper.stored_path) if paper is not None else None,
            Path(run.stored_path) if run is not None else None,
        )

    def paper_document_path(
        self, user_id: int, comparison_id: int, document_id: int | None = None,
    ) -> Path:
        record = self._owned(user_id, comparison_id)
        allowed_ids = self._record_side_ids(record, "paper")
        selected_id = document_id if document_id is not None else int(record.paper_document_id)
        if selected_id not in allowed_ids:
            raise ComparisonNotFound("所选资料不在本次核验的论文侧范围内")
        document = self.session.exec(
            select(SourceDocument).where(
                SourceDocument.id == selected_id,
                SourceDocument.user_id == user_id,
            )
        ).first()
        if document is None:
            raise ComparisonNotFound("本次核验使用的论文资料已删除")
        return Path(document.stored_path)

    def document_chunks(
        self, user_id: int, comparison_id: int, side: str,
        document_id: int | None = None,
    ) -> list[dict]:
        record = self._owned(user_id, comparison_id)
        if side not in {"paper", "run"}:
            raise ComparisonNotFound("证据来源不存在")
        allowed_ids = self._record_side_ids(record, side)
        if document_id is not None:
            if document_id not in allowed_ids:
                raise ComparisonNotFound("所选资料不在本次核验的关联范围内")
            allowed_ids = [document_id]
        by_id = selected_documents(self.session, user_id, tuple(allowed_ids))
        primary_id = record.paper_document_id if side == "paper" else record.run_document_id
        chunks: list[dict] = []
        for selected_id in allowed_ids:
            document = by_id[selected_id]
            rows = self.session.exec(
                select(DocumentChunk)
                .where(DocumentChunk.document_id == document.id)
                .order_by(DocumentChunk.ordinal)
            ).all()
            chunks.extend(
                _candidate_chunk(
                    chunk, document, side=side, primary=document.id == primary_id,
                )
                for chunk in rows
            )
        return chunks


def _comparison_title(metric: str, target: dict | None, run_name: str) -> str:
    parts = []
    if target and target.get("model"):
        parts.append(str(target["model"]))
    parts.append(run_name)
    if target and target.get("table"):
        parts.append(str(target["table"]))
    parts.append(metric)
    return f"实验核验：{' · '.join(parts)}"[:160]

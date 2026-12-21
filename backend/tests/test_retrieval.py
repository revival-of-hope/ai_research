from sqlalchemy import insert
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine

from app.infrastructure.repo.comparison import SqlComparisonRepository
from app.infrastructure.search.retrieval import retrieve_chunks
from app.models.comparison import ComparisonRecord
from app.models.documents import DocumentChunk, SourceDocument


def test_chinese_query_ranks_relevant_chunk_first() -> None:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    SQLModel.metadata.create_all(engine)
    with Session(engine) as session:
        document = SourceDocument(
            user_id=7,
            filename="论文笔记.md",
            media_type="text/markdown",
            size_bytes=120,
            stored_path="/tmp/notes.md",
            status="ready",
        )
        session.add(document)
        session.commit()
        session.refresh(document)
        session.add(DocumentChunk(document_id=document.id, ordinal=0, content="卷积网络基础"))
        session.add(
            DocumentChunk(
                document_id=document.id,
                ordinal=1,
                content="视觉 Transformer 使用自注意力处理图像块。",
            )
        )
        session.commit()

        hits = retrieve_chunks(session, 7, "视觉Transformer注意力", [document.id])

    assert hits
    assert "自注意力" in str(hits[0]["content"])


def test_retrieval_never_crosses_user_boundary() -> None:
    engine = create_engine("sqlite://", poolclass=StaticPool)
    SQLModel.metadata.create_all(engine)
    with Session(engine) as session:
        document = SourceDocument(
            user_id=99,
            filename="private.txt",
            media_type="text/plain",
            size_bytes=20,
            stored_path="/tmp/private.txt",
            status="ready",
        )
        session.add(document)
        session.commit()
        session.refresh(document)
        session.add(DocumentChunk(document_id=document.id, ordinal=0, content="secret evidence"))
        session.commit()

        assert retrieve_chunks(session, 7, "secret", [document.id]) == []


def test_research_and_comparison_find_evidence_after_the_old_candidate_ceiling():
    engine = create_engine("sqlite://", poolclass=StaticPool)
    SQLModel.metadata.create_all(engine)
    with Session(engine) as session:
        document = SourceDocument(
            user_id=7, filename="long-paper.txt", media_type="text/plain",
            size_bytes=100_000, stored_path="/tmp/long-paper.txt",
        )
        session.add(document)
        session.flush()
        session.execute(insert(DocumentChunk), [
            {"document_id": document.id, "ordinal": index, "content": "unrelated background"}
            for index in range(4_001)
        ] + [{"document_id": document.id, "ordinal": 4_001, "content": "NEEDLE evidence"}])
        record = ComparisonRecord(
            user_id=7, conversation_id=1, paper_document_id=document.id,
            run_document_id=2, paper_name=document.filename, run_name="run.txt", metric="NEEDLE",
        )
        session.add(record)
        session.flush()
        hits = retrieve_chunks(session, 7, "NEEDLE", [document.id])
        assert hits[0]["content"] == "NEEDLE evidence"
        repository = SqlComparisonRepository(session)
        assert any(
            chunk["content"] == "NEEDLE evidence"
            for chunk in repository._candidate(document, "NEEDLE")["chunks"]
        )
        assert repository.source_chunks(7, record.id, "paper", "NEEDLE")[0]["ordinal"] == 4_001
        assert repository.document_chunks(7, record.id, "paper")[-1]["ordinal"] == 4_001
    engine.dispose()

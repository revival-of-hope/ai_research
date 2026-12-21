"""Quick/deep attachment scope, shared tools, proposals and apply transactions."""

import json

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelResponse, ToolCallPart, ToolReturnPart
from pydantic_ai.models.function import DeltaToolCall, FunctionModel
from pydantic_ai.models.test import TestModel
from sqlalchemy import event
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine, select

from app.core.config import settings
from app.core.db import get_session
from app.domain.comparison import (
    Evidence,
    assess_comparability,
    build_fields,
    field_dicts,
)
from app.infrastructure.agents.answer import DirectAnswerRunner
from app.infrastructure.agents.research import PydanticResearchRunner
from app.main import app
from app.models.comparison import ComparisonRecord
from app.models.conversations import Conversation, ResearchRun
from app.models.documents import DocumentChunk


@pytest.fixture
def workspace(monkeypatch, tmp_path):
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )

    @event.listens_for(engine, "connect")
    def enable_foreign_keys(connection, _):
        connection.execute("PRAGMA foreign_keys=ON")

    SQLModel.metadata.create_all(engine)
    monkeypatch.setattr("app.main.ensure_admin", lambda: None)
    monkeypatch.setattr(settings, "upload_dir", tmp_path / "uploads")

    def sessions():
        with Session(engine) as session:
            yield session

    app.dependency_overrides[get_session] = sessions
    with TestClient(app) as client:
        yield client, engine
    app.dependency_overrides.clear()
    engine.dispose()


def register(client, email="research@example.com"):
    response = client.post(
        "/api/auth/register", json={"email": email, "password": "passphrase-123"}
    )
    assert response.status_code == 201, response.text
    return response.json()


def create_provider(client):
    response = client.post(
        "/api/account/providers",
        json={
            "name": "Research",
            "base_url": "https://models.example.com/v1",
            "model": "research-model",
            "api_key": "placeholder-test-key",
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def upload(client, filename, content):
    response = client.post(
        "/api/documents",
        files={"upload": (filename, content.encode(), "text/markdown")},
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


def create_comparison(
    workspace,
    client,
    user_id,
    provider_id,
    *,
    paper_text=None,
    run_text=None,
    appendix_text=None,
    paper_id=None,
    run_id=None,
    appendices=None,
    revision=1,
    status="pending",
):
    paper_id = paper_id or upload(
        client,
        "paper.md",
        paper_text
        or (
            "Table 1. Top-1 accuracy on ImageNet-1K.\n"
            "MambaOut-Tiny 82.7% (224x224).\n"
        ),
    )
    run_id = run_id or upload(
        client,
        "run.md",
        run_text
        or (
            "Model: MambaOut-Tiny\nDataset: ImageNet-1K\nSplit: validation\n"
            "Evaluation: 288x288 input\nTop-1 accuracy: 83.452%\n"
        ),
    )
    appendix_id = appendices[0] if appendices else upload(
        client,
        "appendix.md",
        appendix_text
        or (
            "Appendix B. Evaluation split: validation set is used for the main results.\n"
            "The main results use the validation split.\n"
        ),
    )
    engine = workspace[1]
    with Session(engine) as session:
        paper_chunk = session.exec(
            select(DocumentChunk)
            .where(DocumentChunk.document_id == paper_id)
            .order_by(DocumentChunk.ordinal)
        ).first()
        run_chunk = session.exec(
            select(DocumentChunk)
            .where(DocumentChunk.document_id == run_id)
            .order_by(DocumentChunk.ordinal)
        ).first()
        assert paper_chunk and run_chunk
        paper_fields = {
            "dataset": Evidence(
                "ImageNet-1K", "Table 1. Top-1 accuracy on ImageNet-1K.",
                paper_chunk.id, document_id=paper_id, source_type="extracted",
            ),
            "preprocessing": Evidence(
                "224x224", "MambaOut-Tiny 82.7% (224x224)",
                paper_chunk.id, document_id=paper_id, source_type="extracted",
            ),
            "value": Evidence(
                "82.7%", "MambaOut-Tiny 82.7% (224x224)",
                paper_chunk.id, document_id=paper_id, source_type="extracted",
            ),
        }
        run_fields = {
            "dataset": Evidence(
                "ImageNet-1K", "Dataset: ImageNet-1K",
                run_chunk.id, document_id=run_id, source_type="extracted",
            ),
            "split": Evidence(
                "validation", "Split: validation",
                run_chunk.id, document_id=run_id, source_type="extracted",
            ),
            "preprocessing": Evidence(
                "288x288", "Evaluation: 288x288 input",
                run_chunk.id, document_id=run_id, source_type="extracted",
            ),
            "value": Evidence(
                "83.452%", "Top-1 accuracy: 83.452%",
                run_chunk.id, document_id=run_id, source_type="extracted",
            ),
        }
        fields = build_fields(paper_fields, run_fields)
        conversation = Conversation(
            user_id=user_id, title="实验核验"
        )
        session.add(conversation)
        session.flush()
        record = ComparisonRecord(
            user_id=user_id,
            conversation_id=int(conversation.id),
            paper_document_id=paper_id,
            run_document_id=run_id,
            paper_name="paper.md",
            run_name="run.md",
            provider_id=provider_id,
            metric="top-1 accuracy",
            target={"model": "MambaOut-Tiny", "table": "Table 1"},
            comparability=assess_comparability(fields),
            status=status,
            fields=field_dicts(fields),
            materials=[{
                "document_id": appendix_id,
                "filename": "appendix.md",
                "side": "paper",
                "role": "appendix",
            }],
            extra_conditions=[],
            revision=revision,
        )
        session.add(record)
        session.commit()
        ids = (
            int(record.id),
            int(conversation.id),
            int(paper_id),
            int(run_id),
            int(appendix_id),
        )
    return {
        "comparison_id": ids[0],
        "comparison_conversation_id": ids[1],
        "paper_id": ids[2],
        "run_id": ids[3],
        "appendix_id": ids[4],
    }


def sse_events(text):
    events = []
    for frame in text.split("\n\n"):
        lines = [line for line in frame.splitlines() if line.strip()]
        if not lines:
            continue
        name = next(
            line.removeprefix("event: ") for line in lines if line.startswith("event: ")
        )
        data = json.loads(next(
            line.removeprefix("data: ") for line in lines if line.startswith("data: ")
        ))
        events.append((name, data))
    return events


def tool_return_values(messages):
    values = []
    for message in messages:
        for part in message.parts:
            if not isinstance(part, ToolReturnPart):
                continue
            content = part.content
            if isinstance(content, str):
                try:
                    content = json.loads(content)
                except ValueError:
                    pass
            values.append((part.tool_name, content))
    return values


def appendices_label(messages):
    for _, content in reversed(tool_return_values(messages)):
        if not isinstance(content, dict) or not isinstance(content.get("results"), list):
            continue
        for item in content["results"]:
            if isinstance(item, dict) and "appendix" in str(item.get("filename", "")):
                return item["label"]
    return None


def install_quick_model(monkeypatch, stream_function):
    def factory(prepared):
        return DirectAnswerRunner(
            prepared,
            models={"answer": FunctionModel(stream_function=stream_function)},
        )

    monkeypatch.setattr("app.api.research.DirectAnswerRunner", factory)


def submit_search_propose(client, monkeypatch, provider_id, comparison_id, *, fail_after=False):
    captured = {}

    async def stream_function(messages, info):
        returns = tool_return_values(messages)
        if len(returns) == 0:
            yield {
                0: DeltaToolCall(
                    name="search_materials",
                    json_args=json.dumps({
                        "query": "evaluation split validation main results",
                        "comparison_ids": [comparison_id],
                        "side": "paper",
                    }),
                    tool_call_id="call-search",
                )
            }
        elif len(returns) == 1:
            label = appendices_label(messages)
            captured["label"] = label
            yield {
                0: DeltaToolCall(
                    name="propose_update",
                    json_args=json.dumps({
                        "comparison_id": comparison_id,
                        "field": "split",
                        "side": "paper",
                        "value": "validation",
                        "source_label": label,
                        "explanation": "附录说明主实验使用验证集",
                    }),
                    tool_call_id="call-propose",
                )
            }
        elif fail_after:
            raise RuntimeError("provider failed after draft")
        else:
            yield f"已核对 [{captured['label']}]。"

    install_quick_model(monkeypatch, stream_function)
    return client.post(
        "/api/research/ask/stream",
        json={
            "question": "请检查附录里的评估划分",
            "provider_id": provider_id,
            "mode": "quick",
            "comparison_ids": [comparison_id],
            "web_search": False,
        },
    )


def test_quick_comparison_tools_proposal_persistence_and_apply(workspace, monkeypatch):
    client, engine = workspace
    user = register(client)
    provider_id = create_provider(client)
    created = create_comparison(workspace, client, user["id"], provider_id)
    comparison_id = created["comparison_id"]
    captured = {}

    async def stream_function(messages, info):
        returns = tool_return_values(messages)
        step = len(returns)
        if step == 0:
            captured["instructions"] = info.instructions
            yield {
                0: DeltaToolCall(
                    name="search_materials",
                    json_args=json.dumps({
                        "query": "evaluation split validation main results",
                        "comparison_ids": [comparison_id],
                        "side": "paper",
                    }),
                    tool_call_id="call-search",
                )
            }
        elif step == 1:
            label = appendices_label(messages)
            assert label, returns
            captured["label"] = label
            yield {
                0: DeltaToolCall(
                    name="read_evidence",
                    json_args=json.dumps({"source_label": label}),
                    tool_call_id="call-read",
                )
            }
        elif step == 2:
            label = captured["label"]
            yield {
                0: DeltaToolCall(
                    name="propose_update",
                    json_args=json.dumps({
                        "comparison_id": comparison_id,
                        "field": "split",
                        "side": "paper",
                        "value": "validation",
                        "source_label": label,
                        "explanation": "附录说明主实验使用验证集",
                    }),
                    tool_call_id="call-propose",
                )
            }
        else:
            yield f"附录说明主实验使用验证集 [{captured['label']}]。"

    install_quick_model(monkeypatch, stream_function)
    response = client.post(
        "/api/research/ask/stream",
        json={
            "question": "请查一下附录里的评估划分",
            "provider_id": provider_id,
            "mode": "quick",
            "document_ids": [],
            "comparison_ids": [comparison_id],
            "web_search": False,
        },
    )
    assert response.status_code == 200, response.text
    events = sse_events(response.text)
    names = [name for name, _ in events]
    assert "error" not in names
    assert names[0] == "meta" and names[-1] == "done"
    assert set(names) >= {"tool", "proposal", "content", "done"}
    meta = events[0][1]
    assert meta["comparison_ids"] == [comparison_id]
    assert meta["comparison_versions"] == {str(comparison_id): 1}
    done = events[-1][1]
    assert done["saved"] is True
    assert done["comparison_versions"] == {str(comparison_id): 1}
    tool_events = [data for name, data in events if name == "tool"]
    for name in ("search_materials", "read_evidence", "propose_update"):
        starts = [e for e in tool_events if e["name"] == name and e["status"] == "started"]
        completes = [e for e in tool_events if e["name"] == name and e["status"] == "completed"]
        assert len(starts) == len(completes) == 1
        assert starts[0]["call_id"] == completes[0]["call_id"]
        assert starts[0]["message"] and completes[0]["message"]
    search_result = next(
        e["results"] for e in tool_events
        if e["name"] == "search_materials" and e["status"] == "completed"
    )
    appendix_items = [item for item in search_result if "appendix" in item.get("filename", "")]
    assert len(appendix_items) == 1
    assert appendix_items[0]["comparison_ids"] == [comparison_id]
    assert len(appendix_items[0]["content"]) <= 421
    proposal = next(data for name, data in events if name == "proposal")
    assert set(proposal) >= {
        "proposal_id", "comparison_id", "revision", "field", "side", "value",
        "excerpt", "explanation",
    }
    assert proposal["comparison_id"] == comparison_id
    assert proposal["revision"] == 1
    assert proposal["field"] == "split"
    assert proposal["side"] == "paper"
    assert proposal["value"] == "validation"
    assert "validation" in proposal["excerpt"]
    assert "old_value" not in proposal
    run_id = done["run_id"]
    conversation_id = done["conversation_id"]
    with Session(engine) as session:
        run = session.get(ResearchRun, run_id)
        assert run is not None
        assert run.status == "completed"
        assert run.comparison_ids == [comparison_id]
        assert run.comparison_versions == {str(comparison_id): 1}
        assert len(run.proposals) == 1
        assert run.proposals[0]["status"] == "pending"
        assert any(event["type"] == "proposal" for event in run.events)
        assert any(event["type"] == "tool" for event in run.events)
    runs = client.get(
        f"/api/research/conversations/{conversation_id}/runs"
    ).json()
    assert runs[0]["comparison_ids"] == [comparison_id]
    assert runs[0]["comparison_versions"] == {str(comparison_id): 1}
    assert runs[0]["document_ids"] == []
    assert runs[0]["proposal_states"] == {proposal["proposal_id"]: "pending"}
    messages = client.get(
        f"/api/research/conversations/{conversation_id}"
    ).json()
    assert messages[-1]["comparison_versions"] == {str(comparison_id): 1}
    assert any(event["type"] == "proposal" for event in messages[-1]["events"])
    assert any(
        source.get("comparison_id") == comparison_id for source in messages[-1]["sources"]
    )

    apply_path = f"/api/research/runs/{run_id}/proposals/{proposal['proposal_id']}/apply"
    applied = client.post(apply_path, json={"expected_revision": 1})
    assert applied.status_code == 200, applied.text
    applied_record = applied.json()
    assert applied_record["revision"] == 2
    split = next(field for field in applied_record["fields"] if field["key"] == "split")
    assert split["paper"]["value"] == "validation"
    assert "validation" in split["paper"]["excerpt"]
    assert applied_record["status"] == "pending"
    applied_again = client.post(apply_path, json={"expected_revision": 1})
    assert applied_again.status_code == 200, applied_again.text
    assert applied_again.json()["revision"] == 2
    with Session(engine) as session:
        record = session.get(ComparisonRecord, comparison_id)
        assert record.revision == 2
        run = session.get(ResearchRun, run_id)
        assert run.proposals[0]["status"] == "applied"
        assert run.proposals[0]["applied_revision"] == 2
    updated_runs = client.get(
        f"/api/research/conversations/{conversation_id}/runs"
    ).json()
    assert updated_runs[0]["proposal_states"] == {proposal["proposal_id"]: "applied"}
    assert "applied_result" not in updated_runs[0]


def test_apply_rolls_back_all_writes_when_persistence_fails(workspace, monkeypatch):
    client, engine = workspace
    user = register(client)
    provider_id = create_provider(client)
    created = create_comparison(workspace, client, user["id"], provider_id)
    comparison_id = created["comparison_id"]
    response = submit_search_propose(client, monkeypatch, provider_id, comparison_id)
    assert response.status_code == 200, response.text
    events = sse_events(response.text)
    proposal = next(data for name, data in events if name == "proposal")
    run_id = events[0][1]["run_id"]

    from app.infrastructure.repo.research import SqlResearchRepository

    def fail_update(self, *args, **kwargs):
        raise RuntimeError("simulated run persistence failure")

    monkeypatch.setattr(SqlResearchRepository, "update_proposals", fail_update)
    with pytest.raises(RuntimeError, match="simulated run persistence failure"):
        client.post(
            f"/api/research/runs/{run_id}/proposals/{proposal['proposal_id']}/apply",
            json={"expected_revision": 1},
        )
    with Session(engine) as session:
        record = session.get(ComparisonRecord, comparison_id)
        assert record.revision == 1
        split = next(field for field in record.fields if field["key"] == "split")
        assert split["paper"]["value"] is None
        run = session.get(ResearchRun, run_id)
        assert run.proposals[0]["status"] == "pending"
    monkeypatch.undo()
    applied = client.post(
        f"/api/research/runs/{run_id}/proposals/{proposal['proposal_id']}/apply",
        json={"expected_revision": 1},
    )
    assert applied.status_code == 200, applied.text
    assert applied.json()["revision"] == 2


def test_failed_run_does_not_persist_an_applicable_proposal(workspace, monkeypatch):
    client, engine = workspace
    user = register(client)
    provider_id = create_provider(client)
    created = create_comparison(workspace, client, user["id"], provider_id)
    comparison_id = created["comparison_id"]
    response = submit_search_propose(
        client, monkeypatch, provider_id, comparison_id, fail_after=True
    )
    assert response.status_code == 200, response.text
    events = sse_events(response.text)
    names = [name for name, _ in events]
    assert "error" in names
    proposal = next(data for name, data in events if name == "proposal")
    run_id = events[0][1]["run_id"]
    with Session(engine) as session:
        run = session.get(ResearchRun, run_id)
        assert run.status == "failed"
        assert run.proposals == []
    rejected = client.post(
        f"/api/research/runs/{run_id}/proposals/{proposal['proposal_id']}/apply",
        json={"expected_revision": 1},
    )
    assert rejected.status_code == 409


def test_quick_direct_summary_needs_one_request_and_history_keeps_version(
    workspace, monkeypatch
):
    client, engine = workspace
    user = register(client)
    provider_id = create_provider(client)
    created = create_comparison(workspace, client, user["id"], provider_id)
    comparison_id = created["comparison_id"]
    observed = []

    async def stream_function(messages, info):
        observed.append(info.instructions)
        yield "存在输入尺寸冲突 [Comparison 1]。"

    install_quick_model(monkeypatch, stream_function)
    response = client.post(
        "/api/research/ask/stream",
        json={
            "question": "哪项冲突",
            "provider_id": provider_id,
            "mode": "quick",
            "comparison_ids": [comparison_id],
            "web_search": False,
        },
    )
    assert response.status_code == 200, response.text
    events = sse_events(response.text)
    done = events[-1][1]
    assert done["usage"]["requests"] == 1
    assert done["usage"]["tool_calls"] == 0
    assert len(observed) == 1
    assert "核验 #" in observed[0] and "preprocessing" in observed[0]
    assert "mismatch" in observed[0]
    old_run = done["run_id"]
    with Session(engine) as session:
        record = session.get(ComparisonRecord, comparison_id)
        record.revision = 2
        session.add(record)
        session.commit()
    new_response = client.post(
        "/api/research/ask/stream",
        json={
            "question": "再看一次",
            "provider_id": provider_id,
            "mode": "quick",
            "comparison_ids": [comparison_id],
            "web_search": False,
        },
    )
    assert new_response.status_code == 200
    new_done = sse_events(new_response.text)[-1][1]
    assert new_done["comparison_versions"] == {str(comparison_id): 2}
    old_runs = client.get(
        f"/api/research/conversations/{done['conversation_id']}/runs"
    ).json()
    assert next(run for run in old_runs if run["id"] == old_run)["comparison_versions"] == {
        str(comparison_id): 1
    }
    deleted = client.delete(
        f"/api/research/conversations/{created['comparison_conversation_id']}"
    )
    assert deleted.status_code == 204
    missing = client.post(
        "/api/research/ask/stream",
        json={
            "question": "还能看到吗",
            "provider_id": provider_id,
            "mode": "quick",
            "comparison_ids": [comparison_id],
            "web_search": False,
        },
    )
    assert missing.status_code == 404
    old_messages = client.get(
        f"/api/research/conversations/{done['conversation_id']}"
    ).json()
    assert old_messages[-1]["comparison_versions"] == {str(comparison_id): 1}
    assert "输入尺寸冲突" in old_messages[-1]["content"]


def test_dedup_shared_material_and_table_token_matching(workspace, monkeypatch):
    client, _ = workspace
    user = register(client)
    provider_id = create_provider(client)
    first = create_comparison(workspace, client, user["id"], provider_id)
    second = create_comparison(
        workspace,
        client,
        user["id"],
        provider_id,
        paper_id=first["paper_id"],
        appendices=[first["appendix_id"]],
        run_text=(
            "Model: MambaOut-Tiny\nDataset: ImageNet-1K\nSplit: validation\n"
            "Evaluation: 224x224 input\nTop-1 accuracy: 82.8%\n"
        ),
    )
    captured = {}

    async def stream_function(messages, info):
        returns = tool_return_values(messages)
        if not returns:
            yield {
                0: DeltaToolCall(
                    name="search_materials",
                    json_args=json.dumps({
                        "query": "validation split main results",
                        "comparison_ids": [first["comparison_id"], second["comparison_id"]],
                        "side": "paper",
                    }),
                    tool_call_id="call-shared",
                )
            }
        else:
            captured["returns"] = returns[-1][1]
            yield "资料只检索一次 [Comparison 1]。"

    install_quick_model(monkeypatch, stream_function)
    response = client.post(
        "/api/research/ask/stream",
        json={
            "question": "附录说了什么",
            "provider_id": provider_id,
            "mode": "quick",
            "comparison_ids": [first["comparison_id"], second["comparison_id"]],
            "web_search": False,
        },
    )
    assert response.status_code == 200, response.text
    events = sse_events(response.text)
    tool = next(
        data for name, data in events
        if name == "tool" and data["name"] == "search_materials"
        and data["status"] == "completed"
    )
    appendix_items = [
        item for item in tool["results"]
        if "appendix" in item.get("filename", "")
    ]
    assert len(appendix_items) == 1
    assert appendix_items[0]["comparison_ids"] == sorted(
        [first["comparison_id"], second["comparison_id"]]
    )
    assert len(captured["returns"]["results"]) <= len(tool["results"])
    from app.infrastructure.agents.runtime import _table_matches

    assert _table_matches("Table 1: Accuracy", "Table 1")
    assert not _table_matches("Table 10: Accuracy", "Table 1")
    assert not _table_matches("Table 1(b): Accuracy", "Table 1")
    assert _table_matches("Table 1(b): Accuracy", "Table 1(b)")
    assert not _table_matches("Table A.10: Accuracy", "Table A.1")


def test_proposal_apply_rejects_stale_and_archived_record(workspace, monkeypatch):
    client, engine = workspace
    user = register(client)
    provider_id = create_provider(client)
    created = create_comparison(workspace, client, user["id"], provider_id)
    comparison_id = created["comparison_id"]
    captured = {}

    async def stream_function(messages, info):
        returns = tool_return_values(messages)
        if len(returns) == 0:
            yield {
                0: DeltaToolCall(
                    name="search_materials",
                    json_args=json.dumps({
                        "query": "validation split",
                        "comparison_ids": [comparison_id],
                        "side": "paper",
                    }),
                    tool_call_id="call-search",
                )
            }
        elif len(returns) == 1:
            label = appendices_label(messages)
            captured["label"] = label
            yield {
                0: DeltaToolCall(
                    name="propose_update",
                    json_args=json.dumps({
                        "comparison_id": comparison_id,
                        "field": "split",
                        "side": "paper",
                        "value": "validation",
                        "source_label": label,
                        "explanation": "附录说明",
                    }),
                    tool_call_id="call-propose",
                )
            }
        else:
            yield "已整理建议。"

    install_quick_model(monkeypatch, stream_function)
    response = client.post(
        "/api/research/ask/stream",
        json={
            "question": "请把评估划分补到论文侧",
            "provider_id": provider_id,
            "mode": "quick",
            "comparison_ids": [comparison_id],
            "web_search": False,
        },
    )
    assert response.status_code == 200
    events = sse_events(response.text)
    proposal = next(data for name, data in events if name == "proposal")
    run_id = events[0][1]["run_id"]
    apply_path = f"/api/research/runs/{run_id}/proposals/{proposal['proposal_id']}/apply"
    with Session(engine) as session:
        record = session.get(ComparisonRecord, comparison_id)
        record.revision = 2
        session.add(record)
        session.commit()
    stale = client.post(apply_path, json={"expected_revision": 1})
    assert stale.status_code == 409, stale.text
    with Session(engine) as session:
        record = session.get(ComparisonRecord, comparison_id)
        assert record.revision == 2
        run = session.get(ResearchRun, run_id)
        assert run.proposals[0]["status"] == "pending"
    with Session(engine) as session:
        record = session.get(ComparisonRecord, comparison_id)
        record.status = "confirmed"
        record.revision = 3
        session.add(record)
        session.commit()
    archived = client.post(apply_path, json={"expected_revision": 1})
    assert archived.status_code == 409, archived.text
    with Session(engine) as session:
        record = session.get(ComparisonRecord, comparison_id)
        assert record.revision == 3
        assert next(
            field for field in record.fields if field["key"] == "split"
        )["paper"]["value"] is None
        run = session.get(ResearchRun, run_id)
        assert run.proposals[0]["status"] == "pending"


def test_other_user_cannot_attach_or_apply_comparison(workspace, monkeypatch):
    client, _ = workspace
    owner = register(client, "owner@example.com")
    provider_id = create_provider(client)
    created = create_comparison(workspace, client, owner["id"], provider_id)
    comparison_id = created["comparison_id"]
    register(client, "stranger@example.com")
    provider_id = create_provider(client)
    response = client.post(
        "/api/research/ask/stream",
        json={
            "question": "越权查看",
            "provider_id": provider_id,
            "mode": "quick",
            "comparison_ids": [comparison_id],
            "web_search": False,
        },
    )
    assert response.status_code == 404
    assert client.post(
        "/api/research/runs/missing/proposals/missing/apply",
        json={"expected_revision": 1},
    ).status_code == 404


def test_get_comparison_read_evidence_and_scope_refusal(workspace, monkeypatch):
    client, _ = workspace
    user = register(client)
    provider_id = create_provider(client)
    created = create_comparison(workspace, client, user["id"], provider_id)
    comparison_id = created["comparison_id"]

    async def stream_function(messages, info):
        returns = tool_return_values(messages)
        if len(returns) == 0:
            yield {
                0: DeltaToolCall(
                    name="get_comparison",
                    json_args=json.dumps({
                        "comparison_id": comparison_id,
                        "fields": ["preprocessing"],
                    }),
                    tool_call_id="call-get",
                )
            }
        elif len(returns) == 1:
            yield {
                0: DeltaToolCall(
                    name="read_evidence",
                    json_args=json.dumps({
                        "source_label": "Comparison 1",
                        "field": "preprocessing",
                        "side": "paper",
                    }),
                    tool_call_id="call-read",
                )
            }
        elif len(returns) == 2:
            yield {
                0: DeltaToolCall(
                    name="get_comparison",
                    json_args=json.dumps({"comparison_id": comparison_id + 99}),
                    tool_call_id="call-denied",
                )
            }
        else:
            yield "已核对尺寸依据 [Comparison 1]。"

    install_quick_model(monkeypatch, stream_function)
    response = client.post(
        "/api/research/ask/stream",
        json={
            "question": "为什么不能直接比较",
            "provider_id": provider_id,
            "mode": "quick",
            "comparison_ids": [comparison_id],
            "web_search": False,
        },
    )
    assert response.status_code == 200, response.text
    events = sse_events(response.text)
    tools = [data for name, data in events if name == "tool"]
    completed_get = next(
        item for item in tools
        if item["name"] == "get_comparison" and item["status"] == "completed"
    )
    assert completed_get["results"][0]["comparison_id"] == comparison_id
    read = next(
        item for item in tools
        if item["name"] == "read_evidence" and item["status"] == "completed"
    )
    assert read["call_id"] == "tool-2"
    read_payload = read["results"][0]
    assert read_payload["excerpt"] == "MambaOut-Tiny 82.7% (224x224)"
    assert read_payload["side"] == "paper"
    refused = next(
        item for item in tools
        if item["name"] == "get_comparison" and item["status"] == "failed"
    )
    assert "本轮" in refused["message"]
    done = events[-1][1]
    assert done["saved"] is True
    assert done["usage"]["tool_calls"] == 3


def test_deep_research_shares_comparison_tools_and_can_propose(workspace, monkeypatch):
    client, _ = workspace
    user = register(client)
    provider_id = create_provider(client)
    created = create_comparison(workspace, client, user["id"], provider_id)
    comparison_id = created["comparison_id"]
    captured = {}
    researcher_returns = []

    def researcher_function(messages, info):
        returns = tool_return_values(messages)
        if not returns:
            return ModelResponse(parts=[
                ToolCallPart("get_comparison", {"comparison_id": comparison_id})
            ])
        researcher_returns.append(returns[-1][1])
        return ModelResponse(parts=[
            ToolCallPart(
                info.output_tools[0].name,
                {"summary": "已核对", "source_labels": ["Comparison 1"], "gaps": []},
            )
        ])

    async def synthesizer_stream(messages, info):
        returns = tool_return_values(messages)
        if len(returns) == 0:
            yield {
                0: DeltaToolCall(
                    name="search_materials",
                    json_args=json.dumps({
                        "query": "validation split main results",
                        "comparison_ids": [comparison_id],
                        "side": "paper",
                    }),
                    tool_call_id="call-search",
                )
            }
        elif len(returns) == 1:
            label = appendices_label(messages)
            captured["label"] = label
            yield {
                0: DeltaToolCall(
                    name="propose_update",
                    json_args=json.dumps({
                        "comparison_id": comparison_id,
                        "field": "split",
                        "side": "paper",
                        "value": "validation",
                        "source_label": label,
                        "explanation": "深度研究查证附录后建议补充",
                    }),
                    tool_call_id="call-propose",
                )
            }
        else:
            yield f"研究报告完成 [Comparison 1] [{captured['label']}]。"

    models = {
        "supervisor": TestModel(
            call_tools=[],
            custom_output_args={"steps": [{"title": "核对尺寸", "task": "检查预处理条件"}]},
        ),
        "researcher": FunctionModel(researcher_function),
        "reviewer": TestModel(
            call_tools=[],
            custom_output_args={"assessment": "已审阅", "gaps": [], "conflicts": []},
        ),
        "synthesizer": FunctionModel(stream_function=synthesizer_stream),
    }

    def factory(prepared):
        return PydanticResearchRunner(prepared, models=models)

    monkeypatch.setattr("app.api.research.PydanticResearchRunner", factory)
    response = client.post(
        "/api/research/ask/stream",
        json={
            "question": "请查附录并判断能否直接比较",
            "provider_id": provider_id,
            "mode": "deep",
            "max_agents": 1,
            "max_depth": 0,
            "comparison_ids": [comparison_id],
            "web_search": False,
        },
    )
    assert response.status_code == 200, response.text
    events = sse_events(response.text)
    names = [name for name, _ in events]
    assert "error" not in names
    assert {"plan", "agent", "progress", "tool", "proposal", "content", "done"} <= set(names)
    done = events[-1][1]
    assert done["saved"] is True
    proposal = next(data for name, data in events if name == "proposal")
    assert researcher_returns and researcher_returns[0]["comparisons"][0][
        "comparison_id"
    ] == comparison_id
    apply_path = f"/api/research/runs/{done['run_id']}/proposals/{proposal['proposal_id']}/apply"
    applied = client.post(apply_path, json={"expected_revision": 1})
    assert applied.status_code == 200, applied.text
    assert applied.json()["revision"] == 2

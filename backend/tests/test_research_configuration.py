"""Keep collaboration bounds while removing arbitrary input and SDK quotas."""

import pytest
from pydantic import ValidationError

from app.core.config import settings
from app.domain.research import ResearchCommand
from app.infrastructure.agents.settings import (
    configured_research_limits,
    unrestricted_usage_limits,
)
from app.schemas.research import ResearchRequest


@pytest.mark.parametrize("question", ["问", "长问题" * 10_000], ids=["one-character", "long-question"])
def test_research_accepts_short_or_long_questions_and_more_than_thirty_documents(question):
    request = ResearchRequest(question=question, document_ids=list(range(1, 42)))
    command = ResearchCommand(
        question=request.question, document_ids=tuple(request.document_ids),
    )
    assert command.question == question
    assert len(command.document_ids) == 41


@pytest.mark.parametrize("question", ["", " ", "\n\t"])
def test_empty_questions_remain_invalid(question):
    with pytest.raises(ValueError, match="问题不能为空"):
        ResearchCommand(question)


@pytest.mark.parametrize("kwargs", [{"max_agents": 7}, {"max_depth": 3}])
def test_collaboration_boundaries_still_apply_to_http_and_domain(kwargs):
    with pytest.raises(ValidationError):
        ResearchRequest(question="测试", **kwargs)
    with pytest.raises(ValueError, match="超出范围"):
        ResearchCommand("测试", **kwargs)


@pytest.mark.parametrize("mode", ["quick", "deep"])
def test_configured_deadlines_and_concurrency_apply_to_both_modes(monkeypatch, mode):
    monkeypatch.setattr(settings, "research_timeout_seconds", 1000)
    monkeypatch.setattr(settings, "model_request_timeout_seconds", 0)
    monkeypatch.setattr(settings, "research_concurrency", 2)
    limits = configured_research_limits(ResearchCommand("测试", mode=mode, max_agents=6))
    assert limits.timeout_seconds == 1000
    assert limits.request_timeout_seconds is None
    assert limits.max_agents == (0 if mode == "quick" else 6)
    assert limits.concurrency == (1 if mode == "quick" else 2)
    monkeypatch.setattr(settings, "research_timeout_seconds", 0)
    monkeypatch.setattr(settings, "model_request_timeout_seconds", 250)
    limits = configured_research_limits(ResearchCommand("测试", mode=mode))
    assert limits.timeout_seconds is None
    assert limits.request_timeout_seconds == 250


def test_sdk_limits_are_explicitly_disabled():
    limits = unrestricted_usage_limits()
    for field in (
        "request_limit", "tool_calls_limit", "input_tokens_limit",
        "output_tokens_limit", "total_tokens_limit",
    ):
        assert getattr(limits, field) is None

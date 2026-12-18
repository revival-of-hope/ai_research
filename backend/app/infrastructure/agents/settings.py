"""Responses request settings shared by connectivity checks and research."""

from dataclasses import replace

from pydantic_ai.usage import UsageLimits

from app.core.config import settings
from app.domain.research import ResearchCommand, ResearchLimits


def model_request_timeout() -> float | None:
    return settings.model_request_timeout_seconds or None


def research_timeout() -> float | None:
    return settings.research_timeout_seconds or None


def configured_research_limits(command: ResearchCommand) -> ResearchLimits:
    limits = ResearchLimits.for_command(command)
    return replace(
        limits,
        concurrency=min(settings.research_concurrency, max(1, limits.max_agents)),
        timeout_seconds=research_timeout(),
        request_timeout_seconds=model_request_timeout(),
    )


def responses_settings() -> dict:
    """Use the same medium reasoning default for every conversation mode."""
    return {"openai_store": False, "openai_reasoning_effort": "medium"}


def unrestricted_usage_limits() -> UsageLimits:
    """Disable SDK quotas explicitly, including its default request ceiling."""
    return UsageLimits(
        request_limit=None,
        tool_calls_limit=None,
        input_tokens_limit=None,
        output_tokens_limit=None,
        total_tokens_limit=None,
    )

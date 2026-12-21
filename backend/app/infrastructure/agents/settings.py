"""Responses request settings shared by connectivity checks and research."""

from dataclasses import replace
from urllib.parse import urlparse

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


def _host(base_url: str | None) -> str:
    if not base_url:
        return ""
    try:
        return (urlparse(base_url).hostname or "").lower()
    except ValueError:
        return ""


def is_deepseek_responses(
    base_url: str | None, provider_type: str | None = None, model: str | None = None,
) -> bool:
    host = _host(base_url)
    return (
        provider_type == "deepseek"
        or host in {"api.deepseek.com", "agi.tongji.edu.cn"}
    )


def reasoning_effort_for(
    base_url: str | None, provider_type: str | None = None, model: str | None = None,
) -> str:
    """Known Responses capabilities override the common medium default.

    The Tongji gateway rejects ``medium`` for its hosted DeepSeek V4.1 model and
    accepts ``high`` with non-strict function tools.
    """
    if _host(base_url) == "agi.tongji.edu.cn":
        return "high"
    return "medium"


def function_tools_strict(
    base_url: str | None, provider_type: str | None = None, model: str | None = None,
) -> bool | None:
    """Disable strict JSON-schema tool grammar where the backend rejects it."""
    if is_deepseek_responses(base_url, provider_type, model):
        return False
    return None


def responses_settings(
    base_url: str | None = None,
    provider_type: str | None = None,
    model: str | None = None,
) -> dict:
    """Use one shared default unless a known provider capability requires another."""
    return {
        "openai_store": False,
        "openai_reasoning_effort": reasoning_effort_for(base_url, provider_type, model),
    }


def unrestricted_usage_limits() -> UsageLimits:
    """Disable SDK quotas explicitly, including its default request ceiling."""
    return UsageLimits(
        request_limit=None,
        tool_calls_limit=None,
        input_tokens_limit=None,
        output_tokens_limit=None,
        total_tokens_limit=None,
    )

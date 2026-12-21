"""A minimal Pydantic AI Responses connectivity check; never returns provider payloads."""

import asyncio

import httpx
from openai import AsyncOpenAI
from pydantic_ai import Agent
from pydantic_ai.models.openai import OpenAIResponsesModel
from pydantic_ai.providers.openai import OpenAIProvider

from app.core.crypto import decrypt_secret
from app.core.endpoints import validate_provider_url
from app.domain.workspace import ModelPreset
from app.infrastructure.agents.errors import provider_error_message
from app.infrastructure.agents.settings import (
    model_request_timeout,
    responses_settings,
    unrestricted_usage_limits,
)


async def probe_provider(preset: ModelPreset):
    try:
        timeout = model_request_timeout()
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as http:
            client = AsyncOpenAI(
                base_url=validate_provider_url(preset.base_url),
                api_key=decrypt_secret(preset.api_key_encrypted),
                http_client=http,
                max_retries=0,
            )
            model = OpenAIResponsesModel(
                preset.model, provider=OpenAIProvider(openai_client=client)
            )
            agent = Agent(
                model,
                name="provider_connection_test",
                model_settings=responses_settings(
                    preset.base_url, preset.provider_type, preset.model
                ),
            )
            async with asyncio.timeout(timeout):
                result = await agent.run(
                    "Reply with OK only.", usage_limits=unrestricted_usage_limits()
                )
            if not result.output.strip():
                raise RuntimeError("模型没有返回可显示的正文")
    except Exception as error:  # noqa: BLE001 - keep upstream payloads out of HTTP responses.
        raise RuntimeError(provider_error_message(error)) from None

"""Quick conversation runner built on the shared Pydantic AI run foundation."""

from __future__ import annotations

from urllib.parse import urlparse

import httpx  # noqa: F401 - kept as a patch point for transport tests.
from openai import AsyncOpenAI

from app.domain.research import PreparedResearch
from app.infrastructure.agents.materials import MaterialBackend
from app.infrastructure.agents.runtime import _QUICK_POLICY, ResearchDeps, ResearchRuntime


class DirectAnswerRunner(ResearchRuntime):
    def __init__(
        self,
        prepared: PreparedResearch,
        *,
        client: AsyncOpenAI | None = None,
        search=None,
        model=None,
        models=None,
        limits=None,
        material_backend: MaterialBackend | None = None,
    ):
        super().__init__(
            prepared,
            limits=limits,
            models=models,
            model=model,
            client=client,
            search=search,
            material_backend=material_backend,
        )

    def _web_mode(self) -> str:
        command = self.prepared.command
        if not command.web_search:
            return "none"
        host = (urlparse(self.prepared.provider.base_url).hostname or "").lower()
        if host == "api.deepseek.com":
            return "app"
        if host == "agi.tongji.edu.cn":
            return "unsupported"
        return "native"

    def _instructions(self, *, native_search: bool, unsupported_search: bool) -> str:
        instructions = _QUICK_POLICY
        if unsupported_search:
            instructions += (
                "\nThe selected endpoint has no confirmed native web search support. "
                "Use only the supplied local materials and say clearly when information "
                "is missing instead of claiming an online search."
            )
        if self._evidence:
            instructions += "\n\nSupplied evidence:\n" + self.evidence_text()
        elif native_search:
            instructions += "\nNo local evidence was supplied; use native web search only if needed."
        return instructions

    async def _workflow(self) -> None:
        mode = self._web_mode()
        if mode == "app":
            await self._perform_search(self.prepared.command.question, "quick")
        tools = self.common_tools(include_propose=bool(self._comparison_by_id))
        native_search = mode == "native"
        agent = self.build_agent(
            "answer",
            instructions=self._instructions(
                native_search=native_search,
                unsupported_search=mode == "unsupported",
            ),
            output_type=str,
            tools=tools,
            native_search=native_search,
        )
        history = self._short_history()
        await self.stream_agent_answer(
            agent,
            self.prepared.command.question,
            deps=ResearchDeps(self, "answer"),
            history=history,
        )

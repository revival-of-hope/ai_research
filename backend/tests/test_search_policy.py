"""Search is optional, focused, and reused within one research run."""

import asyncio

from pydantic_ai.models.test import TestModel

from app.domain.research import PreparedResearch, ProviderConfig, ResearchCommand
from app.infrastructure.agents.research import PydanticResearchRunner
from app.infrastructure.search.web import WebSearchError


def prepared():
    return PreparedResearch(
        "policy-run", 1, 1, ResearchCommand("根据已有资料整理结论", web_search=True),
        ProviderConfig(1, "Test", "https://example.com/v1", "test", "unused"),
        (), ({"document_id": 1, "filename": "notes.md", "content": "x" * 110_000 + "TAIL_FACT"},),
    )


def test_enabled_web_access_does_not_force_a_search_when_existing_evidence_is_enough():
    async def forbidden_search(query, limit):
        raise AssertionError("No search was requested by the researcher")

    models = {
        "supervisor": TestModel(call_tools=[], custom_output_args={
            "steps": [{"title": "整理资料", "task": "直接使用所选资料"}],
        }),
        "researcher": TestModel(call_tools=[], custom_output_args={
            "summary": "s" * 20_000 + "END_OF_NOTES", "source_labels": ["Local 1"],
            "gaps": [f"gap {index}" for index in range(25)],
        }),
        "reviewer": TestModel(call_tools=[], custom_output_args={
            "assessment": "a" * 9_000, "gaps": [], "conflicts": [],
        }),
        "synthesizer": TestModel(call_tools=[], custom_output_text="已按资料整理 [Local 1]"),
    }
    runner = PydanticResearchRunner(prepared(), models=models, search=forbidden_search)

    async def scenario():
        events = [event async for event in runner.stream()]
        assert events[-1].data["stage"] == "completed"
        assert "TAIL_FACT" in runner._context()
        assert runner.result.content == "已按资料整理 [Local 1]"
        assert runner.result.usage["searches"] == 0
        assert runner.result.usage["requests"] == 4
        assert not any(event.type == "search" for event in events)

    asyncio.run(scenario())


def test_concurrent_and_repeated_identical_queries_make_one_provider_request():
    calls = []

    async def search(query, limit):
        calls.append(query)
        await asyncio.sleep(0)
        return [{"title": "Fact", "url": "https://example.com/fact", "snippet": "Evidence"}]

    runner = PydanticResearchRunner(prepared(), search=search)

    async def scenario():
        first, second = await asyncio.gather(
            runner._search_evidence("specific question", "researcher-1"),
            runner._search_evidence("specific question", "researcher-2"),
        )
        again = await runner._search_evidence("specific question", "researcher-3")
        assert first == second == again
        assert calls == ["specific question"]
        assert runner.budget.searches == 1
        assert len(runner.result.sources) == 2  # One local source and one web source.

    asyncio.run(scenario())


def test_a_failed_search_can_be_retried_and_new_evidence_from_the_same_url_is_retained():
    calls = []

    async def search(query, limit):
        calls.append(query)
        if len(calls) == 1:
            raise WebSearchError("temporary failure")
        return [{
            "title": "Fact", "url": "https://example.com/fact", "snippet": query + " evidence",
        }]

    runner = PydanticResearchRunner(prepared(), search=search)

    async def scenario():
        try:
            await runner._search_evidence("first", "researcher-1")
        except RuntimeError:
            pass
        else:
            raise AssertionError("Expected the first provider request to fail")
        await runner._search_evidence("first", "researcher-1")
        await runner._search_evidence("second", "researcher-2")
        assert calls == ["first", "first", "second"]
        assert "first evidence" in runner._context()
        assert "second evidence" in runner._context()
        assert len(runner.result.sources) == 2

    asyncio.run(scenario())

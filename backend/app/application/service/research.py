import asyncio
import logging
from collections.abc import AsyncIterator, Callable
from contextlib import aclosing
from datetime import UTC, datetime
from typing import Any, Protocol

from app.application.uow.research import ResearchUnitOfWork
from app.domain.comparison import (
    FIELD_LABELS,
    ComparisonConflict,
    Evidence,
    field_status,
    normalize_source_text,
    source_contains_excerpt,
)
from app.domain.research import (
    ConversationRecord,
    PreparedResearch,
    ProposalConflict,
    ProposalNotFound,
    ResearchCommand,
    ResearchError,
    ResearchEvent,
    ResearchResult,
    RunStatus,
)

logger = logging.getLogger(__name__)


class ResearchRunner(Protocol):
    result: ResearchResult

    def stream(self) -> AsyncIterator[ResearchEvent]: ...


def _public_error(error: BaseException) -> str:
    if isinstance(error, BaseExceptionGroup):
        return _public_error(error.exceptions[0])
    if isinstance(error, TimeoutError):
        return "研究超时，请减少研究范围或选择快速模式后重试。"
    if isinstance(error, ResearchError):
        return str(error)
    return "研究未完成。请检查模型预设、服务商额度与网络后重试。"


class ResearchService:
    def __init__(
        self,
        uow_factory: Callable[[], ResearchUnitOfWork],
        runner_factory: Callable[[PreparedResearch], ResearchRunner],
        *,
        comparison_reader: Callable[[int, int], dict] | None = None,
        comparison_updater: Callable[[Any, int, int, list[dict], list[dict], int], dict] | None = None,
        material_backend: Any | None = None,
    ):
        self._uow = uow_factory
        self._runner = runner_factory
        self._comparison_reader = comparison_reader
        self._comparison_updater = comparison_updater
        self._material_backend = material_backend

    def _runner_for(self, prepared: PreparedResearch) -> ResearchRunner:
        runner = self._runner(prepared)
        if self._material_backend is not None and hasattr(runner, "material_backend"):
            runner.material_backend = self._material_backend
        return runner

    def list_conversations(self, user_id: int) -> list[ConversationRecord]:
        with self._uow() as uow:
            return uow.research.list_conversations(user_id)

    def messages(self, user_id: int, conversation_id: int) -> list[dict]:
        with self._uow() as uow:
            return uow.research.messages(user_id, conversation_id)

    def runs(self, user_id: int, conversation_id: int) -> list[dict]:
        with self._uow() as uow:
            return uow.research.runs(user_id, conversation_id)

    def rename(self, user_id: int, conversation_id: int, title: str) -> ConversationRecord:
        with self._uow() as uow:
            conversation = uow.research.rename(user_id, conversation_id, title)
            uow.commit()
            return conversation

    def delete(self, user_id: int, conversation_id: int) -> None:
        with self._uow() as uow:
            uow.research.delete(user_id, conversation_id)
            uow.commit()

    def prepare(self, user_id: int, command: ResearchCommand) -> PreparedResearch:
        with self._uow() as uow:
            prepared = uow.research.start(user_id, command)
            uow.commit()
            return prepared

    def _finish(
        self,
        prepared: PreparedResearch,
        result: ResearchResult,
        status: RunStatus,
        error: str | None = None,
    ) -> None:
        with self._uow() as uow:
            uow.research.finish(prepared, result, status, error)
            uow.commit()

    def _fail(
        self, prepared: PreparedResearch, result: ResearchResult, status: RunStatus, error: str
    ) -> None:
        try:
            self._finish(prepared, result, status, error)
        except Exception as persistence_error:  # noqa: BLE001 - termination is best effort after deletion.
            logger.warning(
                "Could not persist research termination run_id=%s kind=%s",
                prepared.run_id,
                type(persistence_error).__name__,
            )

    async def stream(self, prepared: PreparedResearch) -> AsyncIterator[ResearchEvent]:
        runner = self._runner_for(prepared)
        committed = False
        meta = ResearchEvent(
            "meta",
            {
                "conversation_id": prepared.conversation_id,
                "provider_id": prepared.provider.id,
                "run_id": prepared.run_id,
                "mode": prepared.command.mode,
                "document_ids": list(prepared.command.document_ids),
                "comparison_ids": list(prepared.command.comparison_ids),
                "comparison_versions": dict(prepared.comparison_versions),
            },
        )
        runner.result.events.append({"type": meta.type, "data": meta.data})
        try:
            yield meta
            async with aclosing(runner.stream()) as events:
                async for event in events:
                    yield event
            self._finish(prepared, runner.result, "completed")
            committed = True
            yield ResearchEvent(
                "done",
                {
                    "conversation_id": prepared.conversation_id,
                    "provider_id": prepared.provider.id,
                    "run_id": prepared.run_id,
                    "mode": prepared.command.mode,
                    "saved": True,
                    "sources": runner.result.sources,
                    "usage": runner.result.usage,
                    "document_ids": list(prepared.command.document_ids),
                    "comparison_ids": list(prepared.command.comparison_ids),
                    "comparison_versions": dict(prepared.comparison_versions),
                },
            )
        except (asyncio.CancelledError, GeneratorExit):
            if not committed:
                self._fail(prepared, runner.result, "cancelled", "研究已由用户停止或连接已断开")
            raise
        except Exception as error:  # noqa: BLE001 - sanitize all provider failures at this boundary.
            message = _public_error(error)
            runner.result.events.append(
                {"type": "error", "data": {"message": message, "run_id": prepared.run_id}}
            )
            self._fail(prepared, runner.result, "failed", message)
            yield ResearchEvent("error", {"message": message, "run_id": prepared.run_id})

    def apply_proposal(
        self,
        user_id: int,
        run_id: str,
        proposal_id: str,
        expected_revision: int | None = None,
    ) -> dict:
        with self._uow() as uow:
            run = uow.research.get_run_for_update(user_id, run_id)
            if run.get("status") != "completed":
                raise ProposalConflict("研究尚未成功保存，修改建议不可应用")
            proposals = [dict(item) for item in (run.get("proposals") or [])]
            index = next(
                (
                    position
                    for position, item in enumerate(proposals)
                    if str(item.get("proposal_id")) == str(proposal_id)
                ),
                None,
            )
            if index is None:
                raise ProposalNotFound("修改建议不存在或不属于本次研究")
            proposal = proposals[index]
            if proposal.get("status") == "applied":
                applied = proposal.get("applied_result")
                if isinstance(applied, dict):
                    return applied
            if proposal.get("status") != "pending":
                raise ProposalConflict("该修改建议已失效，请重新生成")
            proposal_revision = int(proposal.get("revision") or 1)
            if expected_revision is not None and int(expected_revision) != proposal_revision:
                raise ProposalConflict(
                    f"修改建议基于第 {proposal_revision} 版，与提交的预期版本不一致，请刷新后重试"
                )
            comparison_id = int(proposal["comparison_id"])
            if self._comparison_updater is None or self._comparison_reader is None:
                raise RuntimeError("核验记录更新接口未配置")
            current = self._comparison_reader(user_id, comparison_id)
            if current.get("status") == "confirmed":
                raise ComparisonConflict("已确认的核验记录不可再修改")
            current_revision = int(current.get("revision") or 1)
            if current_revision != proposal_revision:
                raise ComparisonConflict(
                    f"核验记录已更新（当前第 {current_revision} 版，草稿基于第 {proposal_revision} 版），请刷新后重试"
                )
            rows = [
                row
                for key in ("fields", "extra_conditions")
                for row in (current.get(key) or [])
                if isinstance(row, dict)
            ]
            row = next((item for item in rows if item.get("key") == proposal["field"]), None)
            if row is None:
                raise ComparisonConflict("记录中已不存在该字段，请刷新后重试")
            side = str(proposal.get("side") or "")
            if side not in {"paper", "run"}:
                raise ProposalConflict("修改建议的字段侧别无效")
            current_value = (row.get(side) or {}).get("value")
            if current_value != proposal.get("old_value"):
                raise ComparisonConflict("该字段当前值已变化，请刷新后重新生成建议")
            document_id = proposal.get("document_id")
            chunk_id = proposal.get("chunk_id")
            if document_id is None or chunk_id is None:
                raise ProposalConflict("修改建议缺少可重新验证的原文来源，请重新检索证据")
            excerpt = str(proposal.get("excerpt") or "")
            field = str(proposal["field"])
            candidate = str(proposal["value"])
            claim = Evidence(candidate, excerpt, int(chunk_id))
            supported = (
                field_status(claim, claim, field) != "unknown" if field in FIELD_LABELS
                else bool(normalize_source_text(candidate))
                and normalize_source_text(candidate) in normalize_source_text(excerpt)
            )
            if not supported:
                raise ComparisonConflict("建议摘录无法完整支持候选值，请重新生成更短的建议")
            if self._material_backend is not None:
                fetched = self._material_backend.read_chunk(
                    user_id, int(document_id), int(chunk_id), radius=0
                )
                if fetched is None:
                    raise ComparisonConflict("依据原文已删除或不可打开，请重新检索来源")
                if not source_contains_excerpt(str(fetched.get("content") or ""), excerpt):
                    raise ComparisonConflict("依据原文已变化，请重新检索来源")
            source = {
                "excerpt": excerpt,
                "chunk_id": int(chunk_id),
                "document_id": int(document_id),
            }
            item: dict[str, Any] = {
                "key": field,
                "review_status": "pending",
                f"{side}_value": str(proposal["value"]),
                f"{side}_source": source,
            }
            updates: list[dict] = []
            extra_updates: list[dict] = []
            if field in FIELD_LABELS:
                updates.append(item)
            else:
                item["label"] = str(proposal.get("label") or field)
                if proposal.get("scope"):
                    item["scope"] = str(proposal["scope"])
                extra_updates.append(item)
            updated = self._comparison_updater(
                uow, user_id, comparison_id, updates, extra_updates, proposal_revision
            )
            stored_result = _jsonable(updated)
            proposals[index] = {
                **proposal,
                "status": "applied",
                "applied_at": datetime.now(UTC).isoformat(),
                "applied_by": user_id,
                "applied_revision": int(
                    stored_result.get("revision") or proposal_revision + 1
                ),
                "applied_result": stored_result,
            }
            uow.research.update_proposals(user_id, run_id, proposals)
            uow.commit()
        return updated


def _jsonable(value: Any) -> Any:
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, dict):
        return {str(key): _jsonable(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_jsonable(item) for item in value]
    return value

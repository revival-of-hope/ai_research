"""HTTP endpoints for paper and local-run evidence comparison."""

import asyncio
from typing import Annotated

from fastapi import APIRouter, File, HTTPException, Query, UploadFile
from fastapi.responses import Response
from sqlmodel import Session
from starlette.requests import Request

from app.api.deps import CurrentUser, SessionDep
from app.application.service.comparison import ComparisonService
from app.core.config import settings
from app.domain.comparison import (
    ComparisonConflict,
    ComparisonNotFound,
    ComparisonTimeout,
    EvidenceExtractionError,
)
from app.domain.research import DocumentNotFound, ProviderNotConfigured
from app.infrastructure.agents.comparison import extract_evidence
from app.infrastructure.chart_files import LocalChartFiles
from app.infrastructure.uow.comparison import SqlComparisonUnitOfWork
from app.schemas.comparison import (
    ChartComparison,
    ChartCsvResult,
    ChartPaperRows,
    ChartRunImageUpload,
    ComparisonCreate,
    ComparisonPublic,
    ComparisonSourceChunk,
    ComparisonSummary,
    ComparisonUpdate,
    EvidenceContext,
)

router = APIRouter(prefix="/comparisons", tags=["comparisons"])


async def _cancel_on_disconnect(request: Request, operation: asyncio.Task) -> None:
    while not operation.done():
        await asyncio.sleep(0.1)
        if await request.is_disconnected():
            operation.cancel()
            return


def comparison_service(session: Session) -> ComparisonService:
    bind = session.get_bind()
    return ComparisonService(
        lambda: SqlComparisonUnitOfWork(Session(bind), owns_session=True),
        extract_evidence,
        LocalChartFiles(settings.upload_dir),
        extraction_timeout_seconds=settings.research_timeout_seconds or None,
    )


def _http_error(error: Exception) -> HTTPException:
    if isinstance(error, (DocumentNotFound, ComparisonNotFound)):
        return HTTPException(404, str(error))
    if isinstance(error, ProviderNotConfigured):
        return HTTPException(422, str(error))
    if isinstance(error, ComparisonConflict):
        return HTTPException(409, str(error))
    if isinstance(error, ComparisonTimeout):
        return HTTPException(504, str(error))
    if isinstance(error, EvidenceExtractionError):
        return HTTPException(502, str(error))
    return HTTPException(422, str(error))


@router.get("", response_model=list[ComparisonSummary])
def list_comparisons(user: CurrentUser, session: SessionDep):
    return comparison_service(session).list(int(user.id))


@router.get("/{comparison_id}", response_model=ComparisonPublic)
def get_comparison(comparison_id: int, user: CurrentUser, session: SessionDep):
    try:
        return comparison_service(session).get(int(user.id), comparison_id)
    except (DocumentNotFound, ComparisonNotFound) as error:
        raise _http_error(error) from error


@router.get("/{comparison_id}/evidence/{side}/{key}", response_model=EvidenceContext)
def get_comparison_evidence(
    comparison_id: int, side: str, key: str, user: CurrentUser, session: SessionDep,
    document_id: int | None = Query(default=None, ge=1),
):
    try:
        return comparison_service(session).evidence(
            int(user.id), comparison_id, side, key, document_id,
        )
    except ComparisonNotFound as error:
        raise _http_error(error) from error


@router.get("/{comparison_id}/source-chunks/{side}", response_model=list[ComparisonSourceChunk])
def get_comparison_source_chunks(
    comparison_id: int,
    side: str,
    user: CurrentUser,
    session: SessionDep,
    q: str | None = Query(default=None, min_length=2, max_length=120),
    document_id: int | None = Query(default=None, ge=1),
):
    try:
        return comparison_service(session).source_chunks(
            int(user.id), comparison_id, side, q, document_id,
        )
    except (DocumentNotFound, ComparisonNotFound) as error:
        raise _http_error(error) from error


@router.put("/{comparison_id}/chart", response_model=ComparisonPublic)
def update_comparison_chart(
    comparison_id: int, payload: ChartComparison, user: CurrentUser, session: SessionDep,
):
    try:
        return comparison_service(session).update_chart(
            int(user.id), comparison_id,
            payload.model_dump(
                exclude_none=True, exclude={"view", "expected_revision"},
            ),
            expected_revision=payload.expected_revision,
        )
    except (
        DocumentNotFound, ComparisonNotFound, ComparisonConflict, ValueError,
    ) as error:
        raise _http_error(error) from error


@router.get("/{comparison_id}/chart/paper-page")
def get_comparison_paper_page(
    comparison_id: int, user: CurrentUser, session: SessionDep,
    page: int = Query(default=1, ge=1),
    document_id: int | None = Query(default=None, ge=1),
):
    try:
        image = comparison_service(session).render_paper_page(
            int(user.id), comparison_id, page, document_id,
        )
        return Response(content=image, media_type="image/png")
    except (DocumentNotFound, ComparisonNotFound, ValueError) as error:
        raise _http_error(error) from error


@router.post("/{comparison_id}/chart/run-image", response_model=ChartRunImageUpload)
async def upload_comparison_run_image(
    comparison_id: int, user: CurrentUser, session: SessionDep,
    upload: Annotated[UploadFile, File()],
):
    data = await upload.read(5 * 1024 * 1024 + 1)
    try:
        return comparison_service(session).upload_run_image(
            int(user.id), comparison_id, upload.filename or "image",
            upload.content_type or "", data,
        )
    except (ComparisonNotFound, ValueError) as error:
        raise _http_error(error) from error


@router.get("/{comparison_id}/chart/run-image")
def get_comparison_run_image(
    comparison_id: int, user: CurrentUser, session: SessionDep,
    stored_name: str | None = Query(default=None, max_length=255),
):
    try:
        image, media_type = comparison_service(session).read_run_image(
            int(user.id), comparison_id, stored_name,
        )
        return Response(content=image, media_type=media_type)
    except (ComparisonNotFound, ValueError) as error:
        raise _http_error(error) from error


@router.post("/{comparison_id}/chart/run-csv", response_model=ChartCsvResult)
async def parse_comparison_run_csv(
    comparison_id: int, user: CurrentUser, session: SessionDep,
    upload: Annotated[UploadFile, File()],
):
    data = await upload.read(1024 * 1024 + 1)
    try:
        return comparison_service(session).parse_run_csv(
            int(user.id), comparison_id, upload.filename or "data.csv", data,
        )
    except (ComparisonNotFound, ValueError) as error:
        raise _http_error(error) from error


@router.post("/{comparison_id}/chart/paper-rows", response_model=ChartPaperRows)
def extract_comparison_paper_rows(
    comparison_id: int, user: CurrentUser, session: SessionDep,
    document_id: int | None = Query(default=None, ge=1),
    table: str | None = Query(default=None, min_length=1, max_length=80),
):
    try:
        return comparison_service(session).extract_paper_rows(
            int(user.id), comparison_id, document_id, table,
        )
    except (DocumentNotFound, ComparisonNotFound, ValueError) as error:
        raise _http_error(error) from error


@router.post("", status_code=201, response_model=ComparisonPublic)
async def create_comparison(
    request: Request, payload: ComparisonCreate, user: CurrentUser, session: SessionDep,
):
    operation = asyncio.create_task(comparison_service(session).create(
        int(user.id), payload.paper_document_id,
        payload.run_document_id, payload.provider_id, payload.metric,
        payload.target.model_dump(exclude_none=True) if payload.target else None,
        paper_document_ids=payload.paper_document_ids,
        run_document_ids=payload.run_document_ids,
        goal=payload.goal,
    ))
    disconnect_monitor = asyncio.create_task(_cancel_on_disconnect(request, operation))
    try:
        return await operation
    except (
        DocumentNotFound, ProviderNotConfigured, EvidenceExtractionError,
        ComparisonTimeout, ValueError,
    ) as error:
        raise _http_error(error) from error
    finally:
        disconnect_monitor.cancel()
        if not operation.done():
            operation.cancel()
        await asyncio.gather(disconnect_monitor, operation, return_exceptions=True)


@router.patch("/{comparison_id}", response_model=ComparisonPublic)
def update_comparison(
    comparison_id: int, payload: ComparisonUpdate, user: CurrentUser, session: SessionDep,
):
    data = payload.model_dump(exclude_unset=True)
    try:
        return comparison_service(session).update(
            int(user.id), comparison_id,
            data.get("updates", []), payload.confirm,
            expected_revision=data.get("expected_revision"),
            extra_updates=data.get("extra_updates", []),
            paper_document_ids=data.get("paper_document_ids"),
            run_document_ids=data.get("run_document_ids"),
        )
    except (
        DocumentNotFound, ComparisonNotFound, ComparisonConflict, ValueError,
    ) as error:
        raise _http_error(error) from error

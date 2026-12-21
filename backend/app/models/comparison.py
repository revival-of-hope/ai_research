"""Stored comparison snapshots remain readable if source documents are deleted."""

from datetime import datetime

from sqlalchemy import JSON, Column
from sqlmodel import Field, SQLModel

from app.models.accounts import utcnow


class ComparisonRecord(SQLModel, table=True):
    __tablename__ = "comparison_record"

    id: int | None = Field(default=None, primary_key=True)
    user_id: int = Field(foreign_key="user_account.id", index=True)
    conversation_id: int = Field(foreign_key="conversation.id", unique=True, index=True)
    paper_document_id: int
    run_document_id: int
    paper_name: str = Field(max_length=255)
    run_name: str = Field(max_length=255)
    provider_id: int | None = None
    metric: str = Field(max_length=120)
    target: dict | None = Field(default=None, sa_column=Column(JSON(none_as_null=True)))
    comparability: dict | None = Field(default=None, sa_column=Column(JSON(none_as_null=True)))
    chart: dict | None = Field(default=None, sa_column=Column(JSON(none_as_null=True)))
    status: str = Field(default="pending", max_length=20)
    fields: list[dict] = Field(default_factory=list, sa_column=Column(JSON, nullable=False))
    materials: list[dict] = Field(default_factory=list, sa_column=Column(JSON, nullable=False))
    extra_conditions: list[dict] = Field(
        default_factory=list, sa_column=Column(JSON, nullable=False),
    )
    revision: int = Field(default=1, ge=1)
    created_at: datetime = Field(default_factory=utcnow, index=True)

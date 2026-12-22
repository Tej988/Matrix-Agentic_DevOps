"""Pydantic shapes for the IaC Assistant. Strict-mode JSON schema for the
response model — same convention every other agent in this codebase uses."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class IacChatMessage(BaseModel):
    """One turn in the chat history."""

    role: Literal["user", "assistant"]
    content: str


class IacFile(BaseModel):
    """One file in the active IaC bundle (the Composer's staged scripts)."""

    path: str
    content: str


class IacChatRequest(BaseModel):
    """Inbound payload — the conversation so far + the bundle being edited."""

    messages: list[IacChatMessage] = Field(default_factory=list)
    iac_files: list[IacFile] = Field(default_factory=list)
    cloud: Literal["azure", "aws", "gcp"] = "azure"
    iac_format: Literal["terraform", "arm", "cloudformation", "deployment-manager"] = "terraform"


class IacEdit(BaseModel):
    """A concrete edit the assistant is proposing on a specific file."""

    file: str
    rationale: str
    suggested_content: str | None = None  # full replacement; None if conceptual only


class IacChatResponse(BaseModel):
    """Outbound payload — assistant message + zero-or-more proposed edits."""

    message: str
    edits: list[IacEdit] = Field(default_factory=list)

"""Wire models for the platform (operational data) API."""
from __future__ import annotations

from pydantic import BaseModel, Field


class Deployment(BaseModel):
    id: str
    env: str
    status: str       # success | running | failed | pending
    version: str
    when: str
    by: str


class DriftItem(BaseModel):
    resource: str
    type: str         # Terraform | Kubernetes | Security | Policy
    detail: str
    severity: str     # high | medium | low


class Repository(BaseModel):
    name: str
    provider: str
    branch: str
    score: int
    last_scan: str
    status: str       # passing | warning | failing


class ServiceHealth(BaseModel):
    name: str
    health: str       # healthy | degraded | down
    latency: str
    error_rate: str
    slo: float


class Incident(BaseModel):
    id: str
    title: str
    sev: str
    status: str
    rca: str


class OperationsSummary(BaseModel):
    services: list[ServiceHealth] = Field(default_factory=list)
    incidents: list[Incident] = Field(default_factory=list)

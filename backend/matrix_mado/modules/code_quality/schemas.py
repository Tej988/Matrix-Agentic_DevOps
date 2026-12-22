"""Pydantic wire models for the Code Quality API."""
from __future__ import annotations

from pydantic import BaseModel, Field

from ..agents.schemas import NetworkArchitecture

Severity = str  # "critical" | "high" | "medium" | "low" | "info"
Category = str  # "iac" | "cicd"


class QualityFinding(BaseModel):
    rule_id: str
    title: str
    category: Category
    severity: Severity
    framework: str
    rationale: str
    remediation: str
    status: str  # "pass" | "fail"


class ScanResult(BaseModel):
    score: int
    grade: str
    iac_score: int
    cicd_score: int
    total: int
    passed: int
    by_severity: list[tuple[str, int]] = Field(default_factory=list)
    findings: list[QualityFinding] = Field(default_factory=list)
    passes: list[QualityFinding] = Field(default_factory=list)


class ScanRequest(BaseModel):
    architecture: NetworkArchitecture
    cloud: str = Field(default="azure")

"""Code Quality module HTTP surface — mounted under /api/code-quality.

    POST /api/code-quality/scan   → NetworkArchitecture → ScanResult (findings + score)

Deterministic (no LLM, no DB): a broken rule can't take down other modules and
the endpoint always returns a schema-valid result. Mirrors the frontend engine
so the UI can call the backend for the authoritative score or compute locally.
"""
from __future__ import annotations

from fastapi import APIRouter

from ..modules.code_quality.scan import run_scan
from ..modules.code_quality.schemas import ScanRequest, ScanResult

router = APIRouter(prefix="/api/code-quality", tags=["code-quality"])


@router.post("/scan", response_model=ScanResult)
def post_scan(req: ScanRequest) -> ScanResult:
    return run_scan(req.architecture, req.cloud)

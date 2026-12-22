"""Pre-sales module HTTP surface.

Two layers of endpoints, mounted under `/api/agents`:

**Stateless one-shots** (older, kept for direct calls + tests):
    POST /intent                → free-text brief → StructuredSpec
    POST /proposal              → StructuredSpec → Proposal
    POST /network               → StructuredSpec → NetworkArchitecture + ValidationReport
    POST /network/drawio        → NetworkArchitecture → drawio XML (no LLM)
    POST /network/save          → re-validate edited NetworkArchitecture (no LLM)
    POST /iac                   → StructuredSpec → IaCBundle
    POST /cicd                  → StructuredSpec → CICDBundle
    POST /branching             → StructuredSpec → BranchingStrategy
    POST /policy                → StructuredSpec → PolicyBundle

**Session-scoped CRUD** (new — backed by the sessions table):
    POST   /sessions                              → create from brief
    GET    /sessions                              → list (resume UX)
    GET    /sessions/{id}                         → fetch one
    PATCH  /sessions/{id}                         → update (spec, status, selected_artifacts)
    POST   /sessions/{id}/artifacts/{name}        → run agent + persist
    GET    /sessions/{id}/artifacts/{name}        → fetch persisted artifact

`{name}` ∈ {proposal, network, iac, cicd, branching, policy}.

Each one-shot endpoint stays stateless — a broken specialist agent only
takes itself down, never the rest of the module. The session endpoints
write through to Postgres / SQLite so state survives reloads, multi-user
edits, and (later) audit replay.
"""
from __future__ import annotations

from collections.abc import Callable, Iterator
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session as DbSession

from ..core import UsageInfo, usage_info_from
from ..db import Session as SessionModel
from ..db import get_db
from ..llm import LLMUsage
from ..modules.agents.agents.branching import generate_branching_strategy
from ..modules.agents.agents.cicd import generate_cicd_bundle
from ..modules.agents.agents.iac import generate_iac_bundle
from ..modules.agents.agents.intent import extract_intent
from ..modules.agents.agents.service_extractor import extract_services
from ..modules.agents.agents.network import (
    generate_network_architecture,
    iter_validation_findings,
    summarize_findings,
    to_drawio_xml,
    validate_network,
)
from ..modules.agents.agents.policy import generate_policy_bundle
from ..modules.agents.agents.proposal import generate_proposal
from ..modules.agents.proposal_renderer import render_proposal_md
from ..modules.agents.retrieval import invalidate_retriever_cache
from ..modules.agents.schemas import (
    BranchingStrategy,
    CICDBundle,
    IaCBundle,
    NetworkArchitecture,
    PolicyBundle,
    Proposal,
    ServiceExtraction,
    StructuredSpec,
    ValidationReport,
)
from ..settings import settings
from ._helpers import call_agent

router = APIRouter(prefix="/api/agents", tags=["agents"])


# ─── Artifact dispatch table ─────────────────────────────────────────
# One source of truth for "given an artifact name, which agent runs it?"
# New artifacts only need an entry here — the generic /artifacts/{name}
# route picks them up automatically.

_ARTIFACT_AGENTS: dict[str, Callable[[StructuredSpec], tuple[Any, LLMUsage]]] = {
    "proposal":  generate_proposal,
    "network":   generate_network_architecture,
    "iac":       generate_iac_bundle,
    "cicd":      generate_cicd_bundle,
    "branching": generate_branching_strategy,
    "policy":    generate_policy_bundle,
}


# ─── Requests + responses ────────────────────────────────────────────


class IntentRequest(BaseModel):
    brief: str = Field(..., min_length=20, description="Free-text customer brief")


class IntentResponse(BaseModel):
    spec: StructuredSpec
    usage: UsageInfo


class SpecRequest(BaseModel):
    """Shared request body for every agent that consumes a confirmed spec."""

    spec: StructuredSpec


class ProposalResponse(BaseModel):
    proposal: Proposal
    usage: UsageInfo


class NetworkResponse(BaseModel):
    architecture: NetworkArchitecture
    validation: ValidationReport
    usage: UsageInfo


class DrawioRequest(BaseModel):
    architecture: NetworkArchitecture


class NetworkSaveRequest(BaseModel):
    architecture: NetworkArchitecture


class NetworkSaveResponse(BaseModel):
    architecture: NetworkArchitecture
    validation: ValidationReport


class IaCResponse(BaseModel):
    bundle: IaCBundle
    usage: UsageInfo


class CICDResponse(BaseModel):
    bundle: CICDBundle
    usage: UsageInfo


class BranchingResponse(BaseModel):
    strategy: BranchingStrategy
    usage: UsageInfo


class PolicyResponse(BaseModel):
    bundle: PolicyBundle
    usage: UsageInfo


class ExtractServicesRequest(BaseModel):
    """Body for POST /api/agents/extract-services.

    The Planning Step 1 surface posts the operator's free-text
    objective + the project's selected cloud. The agent reads both
    and returns a structured ServiceExtraction (services, topology
    hint, detected envs, notes) the UI uses to populate Step 2's
    plan markdown + drive the canvas in Step 3.
    """

    objective: str = Field(..., min_length=10, description="Free-text objective the user typed in Step 1.")
    cloud: str = Field(default="azure", description="azure | aws | gcp — drives canonical-name selection.")


class ExtractServicesResponse(BaseModel):
    extraction: ServiceExtraction
    usage: UsageInfo


# ─── Routes ──────────────────────────────────────────────────────────


@router.post("/intent", response_model=IntentResponse)
def post_intent(req: IntentRequest) -> IntentResponse:
    spec, usage = call_agent(extract_intent, req.brief, agent_label="intent extraction")
    return IntentResponse(spec=spec, usage=usage_info_from(usage))


@router.post("/extract-services", response_model=ExtractServicesResponse)
def post_extract_services(req: ExtractServicesRequest) -> ExtractServicesResponse:
    """LLM-driven service extraction for the Planning surface.

    Replaces the regex-only detectNamedServices() the UI ran before —
    handles aliases (acr → Azure Container Registry, keyvault →
    Azure Key Vault, waf → Application Gateway (WAF v2), apim →
    API Management, etc.), reads hub-vs-spoke placement from
    sentence structure, and emits per-env mapping when the brief
    lists Dev/UAT/Prod with different services in each.

    UI falls back to the regex path when this 502s (Foundry down) so
    the Planning surface stays usable offline.
    """
    extraction, usage = call_agent(
        extract_services,
        req.objective,
        req.cloud,
        agent_label="service extraction",
    )
    return ExtractServicesResponse(extraction=extraction, usage=usage_info_from(usage))


@router.post("/proposal", response_model=ProposalResponse)
def post_proposal(req: SpecRequest) -> ProposalResponse:
    proposal, usage = call_agent(
        generate_proposal, req.spec, agent_label="proposal generation"
    )
    return ProposalResponse(proposal=proposal, usage=usage_info_from(usage))


@router.post("/network", response_model=NetworkResponse)
def post_network(req: SpecRequest) -> NetworkResponse:
    arch, usage = call_agent(
        generate_network_architecture, req.spec, agent_label="network generation"
    )
    report = validate_network(arch)
    return NetworkResponse(
        architecture=arch, validation=report, usage=usage_info_from(usage)
    )


@router.post("/network/drawio")
def post_network_drawio(req: DrawioRequest) -> Response:
    """Convert an existing NetworkArchitecture to drawio XML.

    Separated from /network so the frontend can re-render drawio without
    spending tokens on a fresh LLM call.
    """
    xml = to_drawio_xml(req.architecture)
    return Response(
        content=xml,
        media_type="application/xml",
        headers={"Content-Disposition": 'attachment; filename="architecture.drawio"'},
    )


@router.post("/network/save", response_model=NetworkSaveResponse)
def post_network_save(req: NetworkSaveRequest) -> NetworkSaveResponse:
    """Persist edits made in the interactive arch editor.

    Idempotent: accepts an arbitrary `NetworkArchitecture`, re-runs the
    validator (CIDR overlap, subnet containment, unknown service names,
    orphan refs), and echoes both back so the UI can surface issues inline.
    No server-side storage yet — the client owns truth via sessionStorage;
    this endpoint is the validate-on-edit seam for the auto-save UX.
    """
    report = validate_network(req.architecture)
    return NetworkSaveResponse(architecture=req.architecture, validation=report)


@router.post("/network/validate/stream")
def post_network_validate_stream(req: NetworkSaveRequest) -> StreamingResponse:
    """Stream validation findings via SSE as they're discovered.

    Architecture Studio C1 — replaces the debounced "submit + wait for the
    full report" UX with live per-finding streaming. Each finding carries
    a ``target`` (vnet / subnet / service / connection / global) so the
    canvas can render the badge on the affected element the instant the
    backend yields it.

    Event protocol (``text/event-stream``):

      event: validation.started
      data:  {}

      event: validation.finding
      data:  {"severity": "...", "code": "...", "message": "...",
              "target": {"kind": "...", "vnet": "...", ...}}

      event: validation.complete
      data:  {"ok": bool, "issue_count": N, "error_count": N,
              "warning_count": N, "info_count": N, "summary": {...}}

    The endpoint is POST + ``text/event-stream`` (not GET + ``EventSource``)
    because the architecture is too large for the URL — same pattern as
    the L1 orchestrator's ``/workflows/run``. The FE reads with
    ``fetch`` + a body stream reader.
    """
    arch = req.architecture

    def _gen() -> Iterator[str]:
        # Pre-collect findings so we can build the complete summary at the
        # end. The validator is pure-Python + microseconds-fast for any
        # realistic architecture; the SSE shape is what's slow, not the
        # work. Yielding eagerly keeps the contract honest (each finding
        # IS emitted as it's found) without holding state across an async
        # boundary the validator wasn't designed for.
        findings = []
        yield 'event: validation.started\ndata: {}\n\n'
        for finding in iter_validation_findings(arch):
            findings.append(finding)
            yield f"event: validation.finding\ndata: {finding.model_dump_json()}\n\n"

        import json as _json
        complete = summarize_findings(findings, arch)
        yield f"event: validation.complete\ndata: {_json.dumps(complete)}\n\n"

    return StreamingResponse(
        _gen(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
            "Connection": "keep-alive",
        },
    )


@router.post("/iac", response_model=IaCResponse)
def post_iac(req: SpecRequest) -> IaCResponse:
    bundle, usage = call_agent(
        generate_iac_bundle, req.spec, agent_label="iac generation"
    )
    return IaCResponse(bundle=bundle, usage=usage_info_from(usage))


@router.post("/cicd", response_model=CICDResponse)
def post_cicd(req: SpecRequest) -> CICDResponse:
    bundle, usage = call_agent(
        generate_cicd_bundle, req.spec, agent_label="cicd generation"
    )
    return CICDResponse(bundle=bundle, usage=usage_info_from(usage))


@router.post("/branching", response_model=BranchingResponse)
def post_branching(req: SpecRequest) -> BranchingResponse:
    strategy, usage = call_agent(
        generate_branching_strategy, req.spec, agent_label="branching generation"
    )
    return BranchingResponse(strategy=strategy, usage=usage_info_from(usage))


@router.post("/policy", response_model=PolicyResponse)
def post_policy(req: SpecRequest) -> PolicyResponse:
    bundle, usage = call_agent(
        generate_policy_bundle, req.spec, agent_label="policy generation"
    )
    return PolicyResponse(bundle=bundle, usage=usage_info_from(usage))


# ─── Session-scoped CRUD ─────────────────────────────────────────────


class CreateSessionRequest(BaseModel):
    brief: str = Field(..., min_length=20, description="Free-text customer brief")
    selected_artifacts: list[str] = Field(
        default_factory=list,
        description="Which artifacts the user plans to generate (proposal, network, ...)",
    )
    created_by: str | None = Field(
        default=None,
        description="User email/identifier — best-effort until SSO lands",
    )
    run_intent: bool = Field(
        default=True,
        description="Run the intent agent inline on creation. Set False to just store the brief.",
    )


class SessionResponse(BaseModel):
    """Wire model for a session — JSON columns flattened into typed fields."""

    id: str
    brief: str
    spec: dict[str, Any] | None
    selected_artifacts: list[str]
    artifacts: dict[str, Any]
    status: str
    created_by: str | None
    created_at: str
    updated_at: str
    intent_usage: UsageInfo | None = Field(
        default=None,
        description="Set only on creation when run_intent=True. Subsequent fetches omit it.",
    )

    @classmethod
    def from_model(
        cls,
        s: SessionModel,
        intent_usage: UsageInfo | None = None,
    ) -> SessionResponse:
        return cls(
            id=s.id,
            brief=s.brief,
            spec=s.spec,
            selected_artifacts=list(s.selected_artifacts or []),
            artifacts=dict(s.artifacts or {}),
            status=s.status,
            created_by=s.created_by,
            created_at=s.created_at.isoformat(),
            updated_at=s.updated_at.isoformat(),
            intent_usage=intent_usage,
        )


class PatchSessionRequest(BaseModel):
    """Body for PATCH /sessions/{id}. All fields optional — only the
    present ones are written. Useful for the confirm step (spec) or for
    re-selecting artifacts mid-flow.
    """

    spec: StructuredSpec | None = None
    selected_artifacts: list[str] | None = None
    status: str | None = None


class ArtifactResponse(BaseModel):
    name: str
    result: dict[str, Any]
    usage: UsageInfo


def _get_session_or_404(db: DbSession, session_id: str) -> SessionModel:
    s = db.get(SessionModel, session_id)
    if s is None:
        raise HTTPException(status_code=404, detail=f"Session {session_id} not found")
    return s


@router.post("/sessions", response_model=SessionResponse, status_code=201)
def create_session(
    req: CreateSessionRequest,
    db: DbSession = Depends(get_db),
) -> SessionResponse:
    """Create a session from a brief.

    By default the intent agent runs inline so the UI's confirm page can
    render right away. Set `run_intent=False` to defer (e.g. when the
    Foundry endpoint is down — you still want to keep the brief).
    """
    s = SessionModel(
        brief=req.brief,
        selected_artifacts=req.selected_artifacts,
        artifacts={},
        status="draft",
        created_by=req.created_by,
    )

    intent_usage: UsageInfo | None = None
    if req.run_intent:
        spec, usage = call_agent(
            extract_intent, req.brief, agent_label="intent extraction"
        )
        s.spec = spec.model_dump()
        s.status = "intent_extracted"
        intent_usage = usage_info_from(usage)

    db.add(s)
    db.commit()
    db.refresh(s)
    return SessionResponse.from_model(s, intent_usage=intent_usage)


@router.get("/sessions", response_model=list[SessionResponse])
def list_sessions(
    db: DbSession = Depends(get_db),
    status: str | None = None,
    created_by: str | None = None,
    limit: int = 50,
) -> list[SessionResponse]:
    """List sessions, newest-first. Filter by status + user.

    Default page size 50 — UI's resume drawer typically shows <20.
    """
    q = db.query(SessionModel)
    if status is not None:
        q = q.filter(SessionModel.status == status)
    if created_by is not None:
        q = q.filter(SessionModel.created_by == created_by)
    rows = q.order_by(SessionModel.updated_at.desc()).limit(limit).all()
    return [SessionResponse.from_model(s) for s in rows]


@router.get("/sessions/{session_id}", response_model=SessionResponse)
def get_session(
    session_id: str,
    db: DbSession = Depends(get_db),
) -> SessionResponse:
    s = _get_session_or_404(db, session_id)
    return SessionResponse.from_model(s)


@router.patch("/sessions/{session_id}", response_model=SessionResponse)
def update_session(
    session_id: str,
    patch: PatchSessionRequest,
    db: DbSession = Depends(get_db),
) -> SessionResponse:
    """Partial update.

    The most common call is the UI's confirm step writing back the
    user-edited spec — that flips status to `confirmed` automatically.
    """
    s = _get_session_or_404(db, session_id)

    if patch.spec is not None:
        s.spec = patch.spec.model_dump()
        # Bump status forward only if we're still in pre-confirm states
        if s.status in ("draft", "intent_extracted"):
            s.status = "confirmed"
    if patch.selected_artifacts is not None:
        s.selected_artifacts = patch.selected_artifacts
    if patch.status is not None:
        s.status = patch.status

    db.commit()
    db.refresh(s)
    return SessionResponse.from_model(s)


@router.post(
    "/sessions/{session_id}/artifacts/{artifact_name}",
    response_model=ArtifactResponse,
)
def generate_artifact(
    session_id: str,
    artifact_name: str,
    db: DbSession = Depends(get_db),
) -> ArtifactResponse:
    """Run the named specialist agent against the session's spec.

    The result is persisted into `session.artifacts[<name>]` so a refresh
    of the UI shows the same content — no re-burning of tokens.
    """
    agent_func = _ARTIFACT_AGENTS.get(artifact_name)
    if agent_func is None:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown artifact '{artifact_name}'. Valid: {sorted(_ARTIFACT_AGENTS)}",
        )

    s = _get_session_or_404(db, session_id)
    if not s.spec:
        raise HTTPException(
            status_code=400,
            detail="Session has no confirmed spec — call PATCH /sessions/{id} with the spec first",
        )

    spec_obj = StructuredSpec.model_validate(s.spec)

    s.status = "generating"
    db.commit()

    result, usage = call_agent(
        agent_func, spec_obj, agent_label=f"{artifact_name} generation"
    )

    # Mutate JSON column in place — SQLAlchemy doesn't auto-track nested
    # JSON edits, so assigning a new dict is the safe pattern.
    new_artifacts = dict(s.artifacts or {})
    new_artifacts[artifact_name] = {
        "result": result.model_dump(),
        "usage": usage_info_from(usage).model_dump(),
    }
    s.artifacts = new_artifacts

    # Move to 'ready' only when every selected artifact is populated.
    selected = set(s.selected_artifacts or [])
    if selected and selected.issubset(set(new_artifacts.keys())):
        s.status = "ready"
    else:
        s.status = "confirmed"  # back to confirmed; user can run the next one

    db.commit()

    return ArtifactResponse(
        name=artifact_name,
        result=result.model_dump(),
        usage=usage_info_from(usage),
    )


@router.get(
    "/sessions/{session_id}/artifacts/{artifact_name}",
    response_model=ArtifactResponse,
)
def get_artifact(
    session_id: str,
    artifact_name: str,
    db: DbSession = Depends(get_db),
) -> ArtifactResponse:
    """Fetch a persisted artifact without re-running the agent."""
    s = _get_session_or_404(db, session_id)
    blob = (s.artifacts or {}).get(artifact_name)
    if blob is None:
        raise HTTPException(
            status_code=404,
            detail=f"Artifact '{artifact_name}' has not been generated for this session",
        )
    return ArtifactResponse(
        name=artifact_name,
        result=blob["result"],
        usage=UsageInfo.model_validate(blob["usage"]),
    )


# ─── Promote: feedback loop that makes the proposal agent smarter ───


class PromoteResponse(BaseModel):
    session_id: str
    written_to: str
    corpus_size_chars: int


@router.post("/sessions/{session_id}/promote", response_model=PromoteResponse)
def promote_session(
    session_id: str,
    db: DbSession = Depends(get_db),
) -> PromoteResponse:
    """Add this session's generated proposal back into the RAG corpus.

    Once a salesperson is happy with a generated proposal — or has edited
    it and exported the final version — calling this endpoint renders the
    proposal as Markdown (with metadata: client, industry, workloads,
    compliance) and drops it into `<corpus>/_promoted/<session_id>.md`.
    The retriever's cache is invalidated so the very next proposal
    request sees the new example.

    This is the loop that makes the proposal agent get smarter as the
    platform is used: each accepted proposal becomes a style+vocabulary
    reference for the next similar customer.

    Quality control: we DON'T auto-promote on every `ready` status —
    promote is an explicit endorsement. We DON'T deduplicate either; if
    the user promotes a near-duplicate twice, the retriever will see
    both. Filtering is a future concern; for now, the salesperson is
    the gatekeeper.
    """
    s = _get_session_or_404(db, session_id)
    if not s.spec:
        raise HTTPException(
            status_code=400,
            detail="Session has no spec — cannot promote without a confirmed brief",
        )

    blob = (s.artifacts or {}).get("proposal")
    if blob is None:
        raise HTTPException(
            status_code=400,
            detail="Session has no generated proposal — generate one first",
        )

    proposal = Proposal.model_validate(blob["result"])
    spec = StructuredSpec.model_validate(s.spec)
    md = render_proposal_md(proposal, spec=spec, session_id=session_id)

    corpus_dir = settings.proposal_corpus_dir
    if corpus_dir is None:
        raise HTTPException(
            status_code=500,
            detail="MADO_PROPOSAL_CORPUS_DIR is not configured — cannot promote",
        )
    promoted_dir = corpus_dir / "_promoted"
    promoted_dir.mkdir(parents=True, exist_ok=True)
    out_path = promoted_dir / f"{session_id}.md"
    out_path.write_text(md, encoding="utf-8")

    # Drop the cache so the next retrieve() picks up the new file.
    invalidate_retriever_cache()

    return PromoteResponse(
        session_id=session_id,
        written_to=str(out_path),
        corpus_size_chars=len(md),
    )

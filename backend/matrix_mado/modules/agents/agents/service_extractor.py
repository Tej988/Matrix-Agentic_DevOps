"""Service extractor agent.

Takes a free-text objective (the brief the user typed in Step 1 of
the Planning surface) and returns a structured list of cloud services
the user named, with:

  • canonical service name (e.g. "Azure Kubernetes Service",
    "Application Gateway") — matches the names in the UI stencil
    catalog so the canvas can place them
  • category (compute / data / ai / storage / security / networking
    / observability / integration / ai-foundry)
  • placement hint (hub / spoke / either / ambiguous)
  • environments the service belongs in (dev / qa / uat / staging /
    prod or "all")
  • how-many (count, defaults to 1)
  • reason (short quote / paraphrase of why the agent picked this)

Why this exists: the regex detector in plan-gen.ts misses aliases
("acr", "keyvault" without space, "waf", "apim", "container
registry"), can't tell hub vs spoke from natural language, and
can't tell which env a service belongs in. The LLM handles all
three correctly + handles typos + understands "the front-end
firewall" style descriptions the regex never will.

Falls back to the deterministic regex path on the UI side when this
agent returns an error (Foundry down, model unreachable, etc.).
"""
from __future__ import annotations

from ....core import load_prompt, run_structured_agent
from ....llm import LLMUsage
from ....settings import settings
from ..schemas import ServiceExtraction

_SYSTEM_PROMPT = load_prompt(__file__, "service_extractor")


def extract_services(objective: str, cloud: str) -> tuple[ServiceExtraction, LLMUsage]:
    """Run the extractor on a user objective.

    `cloud` is the project's selected cloud — drives which canonical
    service names the model emits (Azure Databricks vs Amazon EMR vs
    Dataproc; AKS vs EKS vs GKE; etc.). Passed as plain text in the
    user message rather than as a separate parameter so the prompt
    is self-contained.
    """
    user_message = (
        f"Target cloud: {cloud}\n\n"
        f"User's objective:\n```\n{objective.strip()}\n```\n\n"
        "Extract the cloud services the user named in this objective. "
        "Use the canonical names listed in the system prompt; resolve "
        "aliases (acr → Azure Container Registry, keyvault → Azure Key "
        "Vault, waf → Application Gateway (WAF SKU), apim → API "
        "Management, etc.). If a service is missing a placement or env "
        "hint in the brief, use `placement=\"either\"` and "
        "`environments=[\"all\"]`."
    )
    return run_structured_agent(
        model=settings.agent_service_extractor_model,
        system_prompt=_SYSTEM_PROMPT,
        user_message=user_message,
        response_model=ServiceExtraction,
        schema_name="ServiceExtraction",
        max_tokens=2500,
        temperature=0.1,
    )

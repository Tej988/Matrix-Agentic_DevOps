"""Smoke-test all three Azure Foundry deployments.

Run from backend/:
    uv run python scripts/check_deployments.py

PASS means the deployment exists, the key is right, and the model responds.
"""
from __future__ import annotations

import sys
import time

from openai import AzureOpenAI

from matrix_mado.settings import settings


def _check_chat(client: AzureOpenAI, deployment: str) -> tuple[bool, str, float]:
    t0 = time.perf_counter()
    try:
        resp = client.chat.completions.create(
            model=deployment,
            messages=[{"role": "user", "content": "Reply with the single word: ok"}],
            max_tokens=5,
            temperature=0,
        )
        dt = time.perf_counter() - t0
        text = (resp.choices[0].message.content or "").strip()
        return True, f"got {text!r}", dt
    except Exception as e:  # noqa: BLE001
        dt = time.perf_counter() - t0
        return False, f"{type(e).__name__}: {e}", dt


def _check_embed(client: AzureOpenAI, deployment: str) -> tuple[bool, str, float]:
    t0 = time.perf_counter()
    try:
        resp = client.embeddings.create(model=deployment, input="ping")
        dt = time.perf_counter() - t0
        dim = len(resp.data[0].embedding)
        return True, f"vector dim={dim}", dt
    except Exception as e:  # noqa: BLE001
        dt = time.perf_counter() - t0
        return False, f"{type(e).__name__}: {e}", dt


def main() -> int:
    print(f"endpoint   : {settings.azure_openai_endpoint}")
    print(f"api_version: {settings.azure_openai_api_version}")
    print(f"provider   : {settings.llm_provider}")
    print()

    client = AzureOpenAI(
        azure_endpoint=settings.azure_openai_endpoint,
        api_key=settings.azure_openai_api_key,
        api_version=settings.azure_openai_api_version,
    )

    checks = [
        ("chat",  settings.deploy_heavy, _check_chat),
        ("chat",  settings.deploy_light, _check_chat),
        ("embed", settings.deploy_embed, _check_embed),
    ]

    all_ok = True
    for kind, deployment, fn in checks:
        ok, detail, dt = fn(client, deployment)
        status = "PASS" if ok else "FAIL"
        print(f"[{status}] {kind:5s}  {deployment:18s}  {dt:5.2f}s  {detail}")
        all_ok = all_ok and ok

    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())

# syntax=docker/dockerfile:1.7
#
# Matrix Agentic DevOps — Backend container.
#
# Multi-stage. Stage 1 installs Python + system deps (Terraform CLI,
# Azure CLI optional, runtime tooling); Stage 2 layers app code on top
# and runs as an unprivileged user.
#
# Mounted at runtime (NOT baked into the image):
#   • /app/mado.db           — SQLite DB (when DATABASE_URL is unset)
#   • /app/.matrix-dev.key   — Fernet master key for encrypted creds
#   • /app/.env              — LLM creds + runtime config (optional;
#                              env vars also work via -e or compose)
#
# Healthcheck verifies BOTH:
#   • FastAPI is alive
#   • the DB is reachable (the cloud-connect list reads the encrypted
#     `cloud_connections` table, so a broken DB fails fast)

# ──────────────────────────────────────────────────────────────────────
# Stage 1 — builder: pip wheels + Terraform binary
# ──────────────────────────────────────────────────────────────────────
FROM python:3.12-slim AS builder

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    DEBIAN_FRONTEND=noninteractive

# Build deps for wheels that need a C compiler (cryptography, psycopg).
RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential gcc curl gnupg lsb-release ca-certificates \
        libpq-dev \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /build

# Layer-cache the dependency install.
COPY requirements.txt ./
RUN pip wheel --wheel-dir /wheels -r requirements.txt

# Fetch Terraform once here so we can copy the static binary into the
# runtime stage without dragging apt + gpg into it.
ARG TERRAFORM_VERSION=1.9.8
RUN curl -fsSL -o /tmp/tf.zip \
      "https://releases.hashicorp.com/terraform/${TERRAFORM_VERSION}/terraform_${TERRAFORM_VERSION}_linux_amd64.zip" \
 && cd /tmp && python -c "import zipfile;zipfile.ZipFile('tf.zip').extractall('.')" \
 && chmod +x /tmp/terraform \
 && mv /tmp/terraform /usr/local/bin/terraform

# ──────────────────────────────────────────────────────────────────────
# Stage 2 — runtime: slim image, no compilers, non-root user
# ──────────────────────────────────────────────────────────────────────
FROM python:3.12-slim AS runtime

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    DEBIAN_FRONTEND=noninteractive \
    PORT=8000

# Runtime libs only — no toolchain. libpq5 is needed at import time by
# psycopg whenever DATABASE_URL points at Postgres.
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates tini libpq5 \
 && apt-get clean && rm -rf /var/lib/apt/lists/*

# Copy Terraform binary + Python wheels from the builder stage.
COPY --from=builder /usr/local/bin/terraform /usr/local/bin/terraform
COPY --from=builder /wheels /wheels
RUN pip install --no-cache-dir /wheels/*.whl && rm -rf /wheels

# Drop privileges. UID 1000 matches typical host bind-mount owner so the
# container can read/write `mado.db` mounted from the host without
# chown gymnastics.
RUN useradd --create-home --uid 1000 --shell /bin/bash matrix
USER matrix
WORKDIR /app

# ── Application code ─────────────────────────────────────────────────
# Everything except dev artifacts (excluded via .dockerignore at repo
# root). Owned by `matrix` so the running process can write to
# /app/mado.db if it's bind-mounted with the same UID.
COPY --chown=matrix:matrix . .

EXPOSE 8000

# Healthcheck — proves the FastAPI router is alive AND the DB is
# readable. The cloud-connect list endpoint touches the encrypted
# column so a missing Fernet key surfaces here, not at first user
# action.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD python -c "import urllib.request as u, os; u.urlopen('http://127.0.0.1:' + os.environ.get('PORT','8000') + '/api/cloud-connect/connections', timeout=3).read()" || exit 1

# tini PID 1 so `docker stop` forwards SIGTERM cleanly to uvicorn.
ENTRYPOINT ["tini", "--"]
CMD ["sh", "-c", "python -m uvicorn matrix_mado.api:app --host 0.0.0.0 --port ${PORT:-8000}"]

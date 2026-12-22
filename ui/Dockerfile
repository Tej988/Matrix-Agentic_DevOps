# syntax=docker/dockerfile:1.7
#
# Matrix Agentic DevOps — UI container.
#
# Two stages:
#   1. build   — Vite production bundle via bun
#   2. runtime — nginx alpine serving the static bundle
#
# Runtime configurability:
#   The backend URL the SPA proxies /api/* to is templated via
#   $BACKEND_UPSTREAM at container start (envsubst on nginx.conf.template).
#   Default: http://backend:8000 (the docker-compose service name).
#   Override examples:
#     docker run -e BACKEND_UPSTREAM=http://10.0.0.5:8000 matrix-ui
#     docker run -e BACKEND_UPSTREAM=https://api.matrix.example.com matrix-ui
#
# Healthcheck hits /healthz (defined in nginx.conf.template).

# ──────────────────────────────────────────────────────────────────────
# Stage 1 — Build the Vite production bundle
# ──────────────────────────────────────────────────────────────────────
FROM oven/bun:1.2-alpine AS build

WORKDIR /app

# Lockfile + manifest first → cached install layer.
COPY package.json ./
COPY bun.lock* ./

RUN bun install --frozen-lockfile

# Source + build. Vite reads NODE_ENV=production by default.
COPY . .
RUN bun run build

# ──────────────────────────────────────────────────────────────────────
# Stage 2 — Serve the static bundle with nginx
# ──────────────────────────────────────────────────────────────────────
FROM nginx:1.27-alpine AS runtime

# envsubst lives in gettext; tini PID 1 for clean signal forwarding.
RUN apk add --no-cache gettext tini wget

# Replace the default site with our templated SPA config.
RUN rm /etc/nginx/conf.d/default.conf
COPY nginx.conf /etc/nginx/templates/default.conf.template

# Built assets.
COPY --from=build /app/dist /usr/share/nginx/html

# Runtime env defaults — overridable per `docker run -e`.
ENV BACKEND_UPSTREAM=http://backend:8000 \
    PORT=80

# Healthcheck against the static /healthz route nginx serves locally.
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT:-80}/healthz || exit 1

EXPOSE 80

# nginx:alpine's entrypoint already runs envsubst on
# /etc/nginx/templates/*.template into /etc/nginx/conf.d/ — that's why
# our template lives in /templates above. We just wrap the default
# launcher in tini for signal hygiene.
ENTRYPOINT ["/sbin/tini", "--", "/docker-entrypoint.sh"]
CMD ["nginx", "-g", "daemon off;"]

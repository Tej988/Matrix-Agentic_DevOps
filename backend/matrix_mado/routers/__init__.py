"""FastAPI routers, one per product module.

`api.py` mounts each router under its module prefix. Adding a new module is:
1. Create routers/<module>.py exporting `router = APIRouter(prefix="/api/<module>", ...)`
2. Register it in `api.py` with `app.include_router(<module>.router)`.

That's it — no central registry, no plugin manifests yet. Manifests come
in Sprint 1 when the admin portal needs to enable/disable modules at runtime.
"""

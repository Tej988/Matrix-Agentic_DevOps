"""Platform module — operational data surfaces (deployments, drift, repositories,
operations health) for the GitOps and Operations modules. Mock-backed today; the
shapes match what a real GitOps/observability integration would return, so the
frontend can fetch from here with a graceful local fallback.
"""

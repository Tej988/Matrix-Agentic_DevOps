"""Per-cloud scanners. Each cloud implements the `Scanner` protocol in
`base.py`; the runner dispatches to the right one by connection.cloud.

Q1 v1 ships Azure (Phase 2) and AWS (Phase 3). GCP / Databricks /
Kubernetes-as-source follow the same shape and drop in beside the
existing two without router changes.
"""

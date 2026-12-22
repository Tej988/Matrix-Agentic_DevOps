"""ClickOps → Terraform import generator.

Reads a `DiscoveredResource[]` selection, emits a deployable Terraform
bundle: `imports.tf` with modern `import { to = ..., id = ... }`
blocks, matching `resource "<type>" "<name>" { ... }` stubs grouped
into network / compute / data / security modules, `versions.tf`
pinning providers, and `README.md` walking the user through the
`terraform init` + `terraform plan` + commit flow.

We emit only files — the user runs `terraform plan` themselves
before committing. v2 (Q2) ships a sandboxed `terraform plan`
button that runs in MATRIX with the same read-only customer creds.

Resource-type mapping lives in `tf_map.py`; the HCL emission in
`generator.py`. Adding a new resource kind = one entry in tf_map
+ optionally a stub-renderer override in `generator.py`.
"""

"""Per-rule modules. One file per rule for grep-ability + PR clarity.

To add a rule:
  1. Drop a file `<domain>_<short_name>.py` in this directory.
  2. Define a module-level `RULE = Rule(...)` with `check` as a closure
     over `DiscoveredResource[]`.
  3. Add the import + reference to `engine._lazy_rules()`.

No other code needs to change. The engine handles aggregation, error
isolation, and reporting.
"""
